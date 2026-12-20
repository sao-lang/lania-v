/**
 * 对象状态原语（`reactive`）。
 *
 * 设计定位：`signal()` 是「整值替换」语义——读一个 signal 追踪的是整个句柄。
 * 当状态是一个对象/数组、且不同读取方只关心其中部分字段时，需要「按路径惰性订阅」：
 * 读 `state.user.name` 只订阅 `user.name`，兄弟字段变化不唤醒。
 *
 * 对外 API（Vue 风格）：
 * - `const state = reactive({...})` 返回可写 Proxy，直接 `state.user.name = 'x'`；
 * - 路径级订阅：读叶子值会订阅该路径的版本号，写入沿路径不可变提交并推进版本号；
 * - `toRaw(state)` 取回原始对象；`snapshot(state)` 取当前快照；
 * - 兼容旧写法：`state.value.user.name`（只读视图）与 `state.set('user.name', v)`。
 *
 * 与框架既有机制的唯一耦合点：每条被读取过的路径持有一个 `signal<number>`
 * 版本号；读取时读版本号建立订阅，写入时按「祖先 + 后代」路径递增版本号。
 * 不引入新的订阅模型，也不依赖运行时自动追踪。
 */
import {
  signal,
  getSignalUpdaters,
  SIGNAL_UPDATERS,
  type Signal,
} from './signal';
import { batch } from './scheduler';
import {
  createPathView,
  createReactiveProxy,
  applyPathValue,
  readPathValue,
  type PathViewRuntime,
  type ReactiveProxyRuntime,
} from './path-view';

export type ReactivePathSegment = string | number;
export type ReactiveUpdater = unknown | ((previous: unknown) => unknown);

export type ReactiveSetter<T> = {
  (value: T | ((previous: T) => T)): void;
  (path: string, value: ReactiveUpdater): void;
  (path: readonly ReactivePathSegment[], value: ReactiveUpdater): void;
  (...pathAndValue: [...ReactivePathSegment[], ReactiveUpdater]): void;
};

export interface Reactive<T> {
  /** 对象状态的可写代理（Vue 风格裸读写）。 */
  readonly proxy: T;
  /** 旧写法兼容：路径只读视图 / 整体写入。 */
  value: T;
  /** 旧写法兼容：按路径写入（`set('user.name', v)`）。 */
  readonly set: ReactiveSetter<T>;
  peek(): T;
  reset(): void;
  snapshot(): T;
  hydrate(snapshot: T): void;
  dispose(): void;
  /**
   * 取某条路径对应的版本号 signal（编译器生成 `updater.deps.add(...)` 用）。
   * 读取该 signal 的 value 即建立路径订阅；写入时由 `bumpForPath` 递增。
   */
  pathVersion(path: readonly ReactivePathSegment[]): Signal<number>;
}

const isObjectLike = (value: unknown): value is Record<PropertyKey, unknown> =>
  typeof value === 'object' && value !== null;

export const isReactive = (value: unknown): value is Reactive<unknown> => {
  return (
    isObjectLike(value) &&
    'set' in value &&
    typeof (value as { set?: unknown }).set === 'function' &&
    'peek' in value &&
    typeof (value as { peek?: unknown }).peek === 'function' &&
    SIGNAL_UPDATERS in value
  );
};

/** 取回原始对象（`reactive()` 包装前的值）。 */
export const toRaw = <T>(state: Reactive<T>): T => state.peek();

/** 取当前状态快照（即原始不可变对象）。 */
export const snapshot = <T>(state: Reactive<T>): T => state.peek();

/** 用外部快照覆盖当前状态（等价于 `state.hydrate`）。 */
export const hydrate = <T>(state: Reactive<T>, next: T): void =>
  state.hydrate(next);

const parsePathString = (path: string): ReactivePathSegment[] => {
  const segments = path.split('.');
  if (segments.some((segment) => segment.length === 0)) {
    throw new TypeError(`reactive.set() received an invalid path: "${path}"`);
  }
  return segments.map((segment) =>
    /^-?\d+$/.test(segment) ? Number(segment) : segment
  );
};

const resolveSetterArgs = (
  args: readonly unknown[]
): { path: ReactivePathSegment[] | null; value: ReactiveUpdater } => {
  if (args.length === 1) {
    return { path: null, value: args[0] as ReactiveUpdater };
  }

  const [first] = args;
  if (args.length === 2 && typeof first === 'string') {
    return { path: parsePathString(first), value: args[1] as ReactiveUpdater };
  }
  if (args.length === 2 && Array.isArray(first)) {
    if (first.length === 0) {
      throw new TypeError('reactive.set() received an empty path array.');
    }
    return {
      path: first as ReactivePathSegment[],
      value: args[1] as ReactiveUpdater,
    };
  }
  return {
    path: args.slice(0, -1) as ReactivePathSegment[],
    value: args[args.length - 1] as ReactiveUpdater,
  };
};

const isPrefix = (short: readonly string[], long: readonly string[]): boolean =>
  short.length <= long.length &&
  short.every((segment, index) => segment === long[index]);

const normalizePath = (
  path: readonly ReactivePathSegment[]
): ReactivePathSegment[] => path.map((segment) => segment);

const pathKey = (path: readonly ReactivePathSegment[]): string =>
  path.map(String).join('\u0000');

const createReactiveState = <T>(initialValue: T): Reactive<T> => {
  const stateSignal = signal<T>(initialValue);

  const pathVersions = new Map<string, Signal<number>>();
  const viewCache = new Map<string, unknown>();
  const proxyCache = new Map<string, unknown>();
  /** pathKey -> 该路径「对象视图」的原始对象与 Proxy（对象身份稳定）。 */
  const rawToProxy = new WeakMap<object, object>();

  const ensureVersion = (
    path: readonly ReactivePathSegment[]
  ): Signal<number> => {
    const key = pathKey(path);
    let version = pathVersions.get(key);
    if (!version) {
      version = signal(0);
      pathVersions.set(key, version);
    }
    return version;
  };

  /**
   * 写入路径 path 后，递增「祖先 + 后代」的版本号。
   *
   * 双向匹配是有意的：写入 `user.name` 时，读 `user` 整棵的订阅者
   * （ownKeys / 展开读取）也应被唤醒；读 `user.age` 的订阅者因为是兄弟
   * 路径不会被匹配。根路径 `[]` 是所有路径的前缀，任何写入都会唤醒它。
   */
  const bumpForPath = (path: readonly ReactivePathSegment[]): void => {
    const next = path.map(String);
    for (const [key, version] of pathVersions) {
      const registered = key.length === 0 ? [] : key.split('\u0000');
      if (isPrefix(next, registered) || isPrefix(registered, next)) {
        version.value = version.peek() + 1;
      }
    }
  };

  const runtime: PathViewRuntime<unknown> = {
    readRoot: () => stateSignal.peek(),
    trackPath: (path) => {
      void ensureVersion(path).value;
    },
    describeReadonly: (path, property) => {
      const target = [...path, property].map(String).join('.');
      return `${target} is read-only. Use reactive.set(${JSON.stringify(target)}, value) to update it.`;
    },
    cache: viewCache,
  };

  const proxyRuntime: ReactiveProxyRuntime = {
    readRoot: () => stateSignal.peek(),
    trackPath: (path) => {
      void ensureVersion(path).value;
    },
    commitValue: (nextValue, path) => {
      commit(applyPathValue(stateSignal.peek(), path, nextValue) as T, path);
    },
    proxyCache,
  };

  const commit = (next: T, path?: readonly ReactivePathSegment[]): void => {
    viewCache.clear();
    proxyCache.clear();
    batch(() => {
      stateSignal.value = next;
      if (path) {
        bumpForPath(path);
      } else {
        // 整棵替换：所有已注册路径都可能变化，统一递增。
        for (const version of pathVersions.values()) {
          version.value = version.peek() + 1;
        }
      }
    });
  };

  const set = ((...args: unknown[]) => {
    const { path, value } = resolveSetterArgs(args);

    if (path === null) {
      const next =
        typeof value === 'function'
          ? (value as (previous: T) => T)(stateSignal.peek())
          : (value as T);
      commit(next);
      return;
    }

    const resolved =
      typeof value === 'function'
        ? (value as (previous: unknown) => unknown)(
            readPathValue(stateSignal.peek(), path)
          )
        : value;
    commit(applyPathValue(stateSignal.peek(), path, resolved) as T, path);
  }) as ReactiveSetter<T>;

  /** 对象的可写代理：每次读取代理时缓存，raw 对象身份不变则复用。 */
  const getProxy = (): T => {
    const raw = stateSignal.peek();
    if (!isObjectLike(raw)) {
      void ensureVersion([]).value;
      return raw;
    }
    const cached = rawToProxy.get(raw);
    if (cached) {
      return cached as T;
    }
    const proxy = createReactiveProxy(proxyRuntime, []) as object;
    rawToProxy.set(raw, proxy);
    return proxy as T;
  };

  const reactiveState = {
    get proxy(): T {
      return getProxy();
    },
    get value(): T {
      const current = stateSignal.peek();
      if (current !== null && typeof current === 'object') {
        return createPathView(runtime, []) as T;
      }
      void ensureVersion([]).value;
      return current;
    },
    set,
    peek: () => stateSignal.peek(),
    reset: () => commit(initialValue),
    snapshot: () => stateSignal.peek(),
    hydrate: (next: T) => commit(next),
    pathVersion: (path: readonly ReactivePathSegment[]) =>
      ensureVersion(normalizePath(path)),
    dispose: () => {
      pathVersions.clear();
      viewCache.clear();
      proxyCache.clear();
      getSignalUpdaters(stateSignal).clear();
    },
  } as unknown as Reactive<T>;

  // 整体写：走 set(value) 同一条提交路径。
  Object.defineProperty(reactiveState, 'value', {
    configurable: true,
    set(next: T) {
      set(next as never);
    },
  });

  // state 本身 signal-like：watch(state, cb) 可用。
  Object.defineProperty(reactiveState, SIGNAL_UPDATERS, {
    value: getSignalUpdaters(stateSignal),
  });

  return reactiveState;
};

/**
 * 创建一个对象状态（Vue 风格可写代理）。
 *
 * 用法：`const state = reactive({ user: { name: 'Ada' } }); state.user.name = 'Grace';`
 *
 * 返回对象同时兼容状态句柄 API（`set`/`peek`/`snapshot`/`hydrate`/`reset`/
 * `dispose`/`pathVersion`/`value`）：数据路径走代理，句柄 API 走内部状态。
 */
export const reactive = <T>(initialValue: T): T & Reactive<T> => {
  const state = createReactiveState(initialValue);
  const proxy = state.proxy as object | T;
  const HANDLE_API = new Set<string | symbol>([
    'value',
    'set',
    'peek',
    'reset',
    'snapshot',
    'hydrate',
    'dispose',
    'pathVersion',
    'proxy',
    SIGNAL_UPDATERS,
  ]);

  if (!isObjectLike(proxy)) {
    return state as unknown as T & Reactive<T>;
  }

  return new Proxy(state as object, {
    get(target, property, receiver) {
      if (typeof property === 'symbol') {
        return Reflect.get(target, property, receiver);
      }
      if (HANDLE_API.has(property)) {
        return Reflect.get(target, property, target);
      }
      return Reflect.get(proxy as object, property, receiver);
    },
    set(target, property, value, receiver) {
      if (typeof property === 'symbol') {
        return Reflect.set(target, property, value, receiver);
      }
      if (HANDLE_API.has(property)) {
        return Reflect.set(target, property, value, target);
      }
      return Reflect.set(proxy as object, property, value, receiver);
    },
    has(target, property) {
      return property in target || property in (proxy as object);
    },
    ownKeys() {
      return Reflect.ownKeys(proxy as object);
    },
    getOwnPropertyDescriptor(target, property) {
      return (
        Reflect.getOwnPropertyDescriptor(proxy as object, property) ??
        Reflect.getOwnPropertyDescriptor(target, property)
      );
    },
    getPrototypeOf() {
      return Reflect.getPrototypeOf(proxy as object);
    },
    deleteProperty(target, property) {
      return Reflect.deleteProperty(proxy as object, property);
    },
    defineProperty(target, property, descriptor) {
      return Reflect.defineProperty(proxy as object, property, descriptor);
    },
  }) as T & Reactive<T>;
};
