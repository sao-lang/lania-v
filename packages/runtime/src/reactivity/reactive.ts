/**
 * 对象状态原语（`createReactive`）。
 *
 * 设计定位：`createSignal` 是「整值替换」语义——读一个 signal 追踪的是整个句柄。
 * 当状态是一个对象/数组、且不同读取方只关心其中部分字段时，需要「按路径惰性订阅」：
 * 读 `state.user.name` 只订阅 `user.name`，兄弟字段变化不唤醒。
 *
 * 与框架既有机制的唯一耦合点：每条被读取过的路径持有一个 `createSignal<number>`
 * 版本号；读取时读版本号建立订阅，写入时按「祖先 + 后代」路径递增版本号。
 * 不引入新的订阅模型，也不依赖运行时自动追踪。
 */
import {
  createSignal,
  getSignalUpdaters,
  SIGNAL_UPDATERS,
  type Signal,
} from './signal';
import { batch } from './scheduler';
import {
  createPathView,
  applyPathValue,
  readPathValue,
  type PathViewRuntime,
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
  /** 路径视图读取 / 整体写入；对象值时按路径精确订阅。 */
  value: T;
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

export const createReactive = <T>(initialValue: T): Reactive<T> => {
  const signal = createSignal<T>(initialValue);

  const pathVersions = new Map<string, Signal<number>>();
  const viewCache = new Map<string, unknown>();

  const ensureVersion = (
    path: readonly ReactivePathSegment[]
  ): Signal<number> => {
    const key = path.join('\u0000');
    let version = pathVersions.get(key);
    if (!version) {
      version = createSignal(0);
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
    readRoot: () => signal.peek(),
    trackPath: (path) => {
      void ensureVersion(path).value;
    },
    describeReadonly: (path, property) => {
      const target = [...path, property].map(String).join('.');
      return `${target} is read-only. Use reactive.set(${JSON.stringify(target)}, value) to update it.`;
    },
    cache: viewCache,
  };

  const commit = (next: T, path?: readonly ReactivePathSegment[]): void => {
    viewCache.clear();
    batch(() => {
      signal.value = next;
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
          ? (value as (previous: T) => T)(signal.peek())
          : (value as T);
      commit(next);
      return;
    }

    const resolved =
      typeof value === 'function'
        ? (value as (previous: unknown) => unknown)(
            readPathValue(signal.peek(), path)
          )
        : value;
    commit(applyPathValue(signal.peek(), path, resolved) as T, path);
  }) as ReactiveSetter<T>;

  const reactive: Reactive<T> = {
    get value(): T {
      const current = signal.peek();
      if (current !== null && typeof current === 'object') {
        return createPathView(runtime, []) as T;
      }
      void ensureVersion([]).value;
      return current;
    },
    set,
    peek: () => signal.peek(),
    reset: () => commit(initialValue),
    snapshot: () => signal.peek(),
    hydrate: (next: T) => commit(next),
    pathVersion: (path) => ensureVersion(normalizePath(path)),
    dispose: () => {
      pathVersions.clear();
      viewCache.clear();
      getSignalUpdaters(signal).clear();
    },
  } as Reactive<T>;

  // 整体写：走 set(value) 同一条提交路径。
  Object.defineProperty(reactive, 'value', {
    configurable: true,
    set(next: T) {
      set(next as never);
    },
  });

  // reactive 本身 signal-like：watch(reactive, cb) 可用。
  Object.defineProperty(reactive, SIGNAL_UPDATERS, {
    value: getSignalUpdaters(signal),
  });

  return reactive;
};

/**
 * 与旧 `isStore` 兼容的别名已移除：对象状态统一通过 `isReactive` 判定。
 */
