/**
 * Store：一份深层响应式状态。
 *
 * `createStore(initial)` 返回的 store 本身就是 signal-like 对象：
 * - `store.value.profile.city` 读按路径登记订阅，兄弟字段变化不重跑；
 * - `store.set('profile.city', v)` 不可变更新，只通知受影响路径；
 * - `store.peek()` / `store.snapshot()` / `store.hydrate()` 提供无订阅读取与快照恢复。
 *
 * 多实例隔离靠「每个 createStore 返回独立实例 + 显式传引用」，不使用隐式上下文栈。
 */
import {
  batch,
  createSignal,
  getSignalUpdaters,
  SIGNAL_UPDATERS,
  createPathView,
  applyPathValue,
  freezeDeep,
  readPathValue,
  type PathViewRuntime,
  type Signal,
} from '@lania-v/runtime/internal';

export type StorePathSegment = string | number;
export type StoreUpdater = unknown | ((previous: unknown) => unknown);

export type StoreSetter<T> = {
  (value: T | ((previous: T) => T)): void;
  (path: string, value: StoreUpdater): void;
  (path: readonly StorePathSegment[], value: StoreUpdater): void;
  (...pathAndValue: [...StorePathSegment[], StoreUpdater]): void;
};

export interface Store<T> {
  /** 路径视图读取 / 整体写入。对象值时按路径精确订阅。 */
  value: T;
  /** 路径写入（dot string / 数组 / 分段参数）。 */
  readonly set: StoreSetter<T>;
  /** 不建立订阅的整份读取。 */
  peek(): T;
  /** 回到初始值。 */
  reset(): void;
  /** 当前整份状态快照。 */
  snapshot(): T;
  /** 从快照恢复整份状态。 */
  hydrate(snapshot: T): void;
  /** 清空订阅与路径版本，store 不再可用。 */
  dispose(): void;
}

const isObjectLike = (value: unknown): value is Record<PropertyKey, unknown> =>
  typeof value === 'object' && value !== null;

const parsePathString = (path: string): StorePathSegment[] => {
  const segments = path.split('.');
  if (segments.some((segment) => segment.length === 0)) {
    throw new TypeError(`store.set() received an invalid path: "${path}"`);
  }
  return segments.map((segment) =>
    /^-?\d+$/.test(segment) ? Number(segment) : segment
  );
};

const resolveSetterArgs = (
  args: readonly unknown[]
): { path: StorePathSegment[] | null; value: StoreUpdater } => {
  if (args.length === 1) {
    return { path: null, value: args[0] as StoreUpdater };
  }

  const [first] = args;
  if (args.length === 2 && typeof first === 'string') {
    return { path: parsePathString(first), value: args[1] as StoreUpdater };
  }
  if (args.length === 2 && Array.isArray(first)) {
    if (first.length === 0) {
      throw new TypeError('store.set() received an empty path array.');
    }
    return {
      path: first as StorePathSegment[],
      value: args[1] as StoreUpdater,
    };
  }
  return {
    path: args.slice(0, -1) as StorePathSegment[],
    value: args[args.length - 1] as StoreUpdater,
  };
};

export const createStore = <T>(initialValue: T): Store<T> => {
  const signal = createSignal<T>(initialValue);

  // 路径版本 signal：每条被读取过的路径对应一个版本号。
  const pathVersions = new Map<string, Signal<number>>();
  const viewCache = new Map<string, unknown>();

  const ensurePathVersion = (
    path: readonly StorePathSegment[]
  ): Signal<number> => {
    const key = path.join('\u0000');
    const existing = pathVersions.get(key);
    if (existing) {
      return existing;
    }
    const created = createSignal(0);
    pathVersions.set(key, created);
    return created;
  };

  const isPrefix = (
    short: readonly string[],
    long: readonly string[]
  ): boolean =>
    short.length <= long.length &&
    short.every((segment, index) => segment === long[index]);

  const notifyRoot = (previous: T, next: T): void => {
    for (const [key, version] of pathVersions) {
      if (key.length === 0) {
        version.value = version.peek() + 1;
        continue;
      }
      const registered = key.split('\u0000');
      if (
        Object.is(
          readPathValue(previous, registered),
          readPathValue(next, registered)
        )
      ) {
        continue;
      }
      version.value = version.peek() + 1;
    }
  };

  const notifyPath = (path: readonly StorePathSegment[]): void => {
    const normalized = path.map(String);
    for (const [key, version] of pathVersions) {
      if (key.length === 0) {
        continue;
      }
      const registered = key.split('\u0000');
      if (isPrefix(normalized, registered)) {
        version.value = version.peek() + 1;
      }
    }
  };

  const runtime: PathViewRuntime<unknown> = {
    readRoot: () => signal.peek(),
    trackPath: (path) => {
      void ensurePathVersion(path).value;
    },
    describeReadonly: (path, property) => {
      const target = [...path, property].map(String).join('.');
      return `${target} is read-only. Use store.set(${JSON.stringify(target)}, value) to update it.`;
    },
    cache: viewCache,
    transformLeaf: (value) => freezeDeep(value),
  };

  const commit = (next: T, path?: readonly StorePathSegment[]): void => {
    const previous = signal.peek();
    viewCache.clear();
    signal.value = next;
    batch(() => {
      if (path) {
        notifyPath(path);
      } else {
        notifyRoot(previous, next);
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
  }) as StoreSetter<T>;

  const store = {
    get value(): T {
      const current = signal.peek();
      if (current !== null && typeof current === 'object') {
        return createPathView(runtime, []) as T;
      }
      void signal.value;
      void ensurePathVersion([]).value;
      return current;
    },
    set value(next: T) {
      set(next as never);
    },
    set,
    peek: () => signal.peek(),
    reset: () => commit(initialValue),
    snapshot: () => signal.peek(),
    hydrate: (next: T) => commit(next),
    dispose: () => {
      pathVersions.clear();
      viewCache.clear();
      getSignalUpdaters(signal).clear();
    },
  } as Store<T>;

  // store 自身即 signal-like：watch(store, cb) / createMemo 读 store.value 都走统一 updater。
  Object.defineProperty(store, SIGNAL_UPDATERS, {
    value: getSignalUpdaters(signal),
  });

  return store;
};

export const isStore = (value: unknown): value is Store<unknown> => {
  return (
    isObjectLike(value) &&
    'set' in value &&
    typeof (value as { set?: unknown }).set === 'function' &&
    'peek' in value &&
    typeof (value as { peek?: unknown }).peek === 'function' &&
    SIGNAL_UPDATERS in value
  );
};
