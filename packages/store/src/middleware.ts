/**
 * Store 中间件。
 *
 * 设计原则：中间件只包一层读写链路，不改变 Store 的读写语义。
 */
import { batch, watch } from '@lania-v/runtime/reactivity';
import type { Store } from './store';

export interface PersistOptions<T> {
  /** 存储 key。 */
  key: string;
  /** 存储实现，默认 `localStorage`。 */
  storage?: StorageLike;
  /** 只持久化部分字段；返回 `undefined` 表示整份持久化。 */
  pick?: (value: T) => unknown;
  /** 反序列化后的合并策略，默认整体替换。 */
  merge?: (persisted: unknown, current: T) => T;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

const resolveStorage = (storage?: StorageLike): StorageLike | null => {
  if (storage) {
    return storage;
  }

  return typeof globalThis.localStorage === 'undefined'
    ? null
    : globalThis.localStorage;
};

/**
 * 持久化中间件。
 *
 * ```ts
 * const settings = persist(createStore({ theme: 'dark' }), {
 *   key: 'app.settings',
 * });
 * ```
 */
export const persist = <T>(
  store: Store<T>,
  options: PersistOptions<T>
): Store<T> => {
  const storage = resolveStorage(options.storage);

  if (!storage) {
    return store;
  }

  try {
    const raw = storage.getItem(options.key);

    if (raw !== null) {
      const parsed = JSON.parse(raw) as unknown;
      const next = options.merge
        ? options.merge(parsed, store.peek())
        : (parsed as T);
      store.value = next;
    }
  } catch {
    // 反序列化失败时保留初始值。
  }

  watch(store, (current) => {
    try {
      const payload = options.pick ? options.pick(current) : current;
      storage.setItem(options.key, JSON.stringify(payload));
    } catch {
      // 写入失败时保持内存状态可用。
    }
  });

  return store;
};

export interface HistoryOptions {
  /** 历史上限，默认 50。 */
  limit?: number;
}

export interface HistoryControls {
  undo(): void;
  redo(): void;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  clear(): void;
}

/** 历史记录中间件：记录 store 的整体快照，支持 undo / redo。 */
export const withHistory = <T>(
  store: Store<T>,
  options: HistoryOptions = {}
): HistoryControls => {
  const limit = options.limit ?? 50;
  const past: T[] = [];
  const future: T[] = [];
  let applying = false;

  watch(store, (current) => {
    if (applying) {
      return;
    }

    past.push(current);

    if (past.length > limit) {
      past.shift();
    }

    future.length = 0;
  });

  const restore = (value: T): void => {
    applying = true;

    try {
      batch(() => {
        store.value = value;
      });
    } finally {
      applying = false;
    }
  };

  return {
    get canUndo() {
      return past.length > 0;
    },
    get canRedo() {
      return future.length > 0;
    },
    undo(): void {
      const previous = past.pop();

      if (previous === undefined) {
        return;
      }

      future.push(store.peek());
      restore(previous);
    },
    redo(): void {
      const next = future.pop();

      if (next === undefined) {
        return;
      }

      past.push(store.peek());
      restore(next);
    },
    clear(): void {
      past.length = 0;
      future.length = 0;
    },
  };
};

export interface DevtoolsOptions {
  /** 调试通道名，默认 `lania-store`。 */
  name?: string;
  /** 额外附加的标签。 */
  tags?: Record<string, unknown>;
}

export interface DevtoolsHooks {
  /** 监听 store 快照变化；返回停止函数。 */
  subscribe(listener: (snapshot: unknown, label: string) => void): () => void;
  /** 主动拍一张快照。 */
  snapshot(label?: string): unknown;
}

/** Devtools 中间件：把写入事件投递到全局 hook 上。 */
export const withDevtools = <T>(
  store: Store<T>,
  options: DevtoolsOptions = {}
): DevtoolsHooks => {
  const name = options.name ?? 'lania-store';
  const listeners = new Set<(snapshot: unknown, label: string) => void>();
  const enabled = isDevEnvironment();

  const emit = (label: string): void => {
    if (!enabled || listeners.size === 0) {
      return;
    }

    const snapshot = store.snapshot();
    const hook = (
      globalThis as { __LANIA_STORE_DEVTOOLS__?: (payload: unknown) => void }
    ).__LANIA_STORE_DEVTOOLS__;

    hook?.({ name, label, tags: options.tags, snapshot });

    for (const listener of [...listeners]) {
      listener(snapshot, label);
    }
  };

  return {
    subscribe(listener) {
      if (!enabled) {
        return () => undefined;
      }

      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot(label = 'snapshot') {
      emit(label);
      return store.snapshot();
    },
  };
};

const isDevEnvironment = (): boolean => {
  const flag = (
    globalThis as {
      __LANIA_DEV__?: boolean;
      process?: { env?: { NODE_ENV?: string } };
    }
  ).__LANIA_DEV__;

  if (typeof flag === 'boolean') {
    return flag;
  }

  const nodeEnv = (globalThis as { process?: { env?: { NODE_ENV?: string } } })
    .process?.env?.NODE_ENV;

  return nodeEnv !== 'production';
};
