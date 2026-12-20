/**
 * 路径级只读视图（内部工具）。
 *
 * 由 `reactive()` 使用：读取对象字段时按路径登记订阅，
 * 兄弟字段变化不会唤醒只关心特定路径的 updater。本模块不进入任何公共入口。
 */
export interface PathViewRuntime<T> {
  readRoot: () => T;
  trackPath: (path: readonly (string | number)[]) => void;
  describeReadonly: (
    path: readonly (string | number)[],
    property: PropertyKey
  ) => string;
  cache: Map<string, unknown>;
  transformLeaf?: (value: unknown) => unknown;
}

const readPathValue = (
  value: unknown,
  path: readonly (string | number)[]
): unknown => {
  return path.reduce<unknown>((current, segment) => {
    if (current === null || typeof current !== 'object') {
      return undefined;
    }
    return (current as Record<string | number, unknown>)[segment];
  }, value);
};

export { readPathValue };

const ARRAY_MUTATORS = new Set<PropertyKey>([
  'push',
  'pop',
  'shift',
  'unshift',
  'splice',
  'sort',
  'reverse',
  'fill',
  'copyWithin',
]);

/**
 * 只读视图：用于 `state.value.user.name` 兼容写法。
 *
 * 写入请使用 `reactive()` 顶层 Proxy 的直接赋值（Vue 风格）或 `state.set(path, value)`。
 */
export const createPathView = (
  runtime: PathViewRuntime<unknown>,
  path: readonly (string | number)[] = []
): unknown => {
  const key = path.join('\u0000');
  const cached = runtime.cache.get(key);

  if (cached) {
    return cached;
  }

  const current = readPathValue(runtime.readRoot(), path);

  if (current === null || typeof current !== 'object') {
    runtime.cache.set(key, current);
    return current;
  }

  const target = Array.isArray(current) ? [] : {};

  const view = new Proxy(target, {
    get(_target, property) {
      const raw = readPathValue(runtime.readRoot(), path);

      if (typeof property === 'symbol') {
        if (property === Symbol.iterator) {
          const snapshot = Array.isArray(raw) ? [...raw] : null;
          return snapshot
            ? snapshot[Symbol.iterator].bind(snapshot)
            : undefined;
        }
        const proto = Array.isArray(raw) ? Array.prototype : Object.prototype;
        return Reflect.get(proto, property);
      }

      if (Array.isArray(raw) && ARRAY_MUTATORS.has(property)) {
        throw new TypeError(runtime.describeReadonly(path, property));
      }

      const nextPath = [...path, property];
      const nextValue = readPathValue(runtime.readRoot(), nextPath);

      if (typeof nextValue === 'function') {
        const owner = readPathValue(runtime.readRoot(), path);
        return (nextValue as Function).bind(owner);
      }

      if (nextValue !== null && typeof nextValue === 'object') {
        // 读到对象本身不订阅该路径的版本号：只有真正读取叶子值时才算依赖。
        // 否则读 `profile.city` 会顺带订阅 `profile`，写 `profile.zip` 就会误唤醒。
        return createPathView(runtime, nextPath);
      }

      runtime.trackPath(nextPath);
      return runtime.transformLeaf
        ? runtime.transformLeaf(nextValue)
        : nextValue;
    },
    set(_target, property) {
      throw new TypeError(runtime.describeReadonly(path, property));
    },
    deleteProperty(_target, property) {
      throw new TypeError(runtime.describeReadonly(path, property));
    },
    defineProperty(_target, property) {
      throw new TypeError(runtime.describeReadonly(path, property));
    },
    has(_target, property) {
      runtime.trackPath(path);
      const raw = readPathValue(runtime.readRoot(), path);
      return raw !== null && typeof raw === 'object'
        ? property in (raw as object)
        : false;
    },
    ownKeys() {
      runtime.trackPath(path);
      const raw = readPathValue(runtime.readRoot(), path);
      return raw !== null && typeof raw === 'object'
        ? Reflect.ownKeys(raw as object)
        : [];
    },
    getOwnPropertyDescriptor(_target, property) {
      if (typeof property === 'symbol') {
        return undefined;
      }

      const raw = readPathValue(runtime.readRoot(), path);

      if (Array.isArray(raw) && property === 'length') {
        return {
          configurable: false,
          enumerable: false,
          value: raw.length,
          writable: true,
        };
      }

      if (
        raw === null ||
        typeof raw !== 'object' ||
        !(property in (raw as object))
      ) {
        return undefined;
      }

      runtime.trackPath([...path, property as string]);

      return {
        configurable: true,
        enumerable: true,
        writable: Array.isArray(raw),
        value: (raw as Record<PropertyKey, unknown>)[property],
      };
    },
    getPrototypeOf() {
      return Array.isArray(readPathValue(runtime.readRoot(), path))
        ? Array.prototype
        : Object.prototype;
    },
  });

  runtime.cache.set(key, view);
  return view;
};

/**
 * 可写代理视图（Vue 风格）：读取按路径订阅版本号，直接赋值即沿路径提交不可变更新。
 *
 * - 读到叶子值会订阅该路径；
 * - 读到对象/数组返回子代理（不订阅自身路径）；
 * - 写入走 `commit(value, path)`，由 `reactive()` 决定订阅推进与批处理。
 */
export interface ReactiveProxyRuntime {
  readRoot: () => unknown;
  trackPath: (path: readonly (string | number)[]) => void;
  commitValue: (nextValue: unknown, path: readonly (string | number)[]) => void;
  proxyCache: Map<string, unknown>;
}

export const createReactiveProxy = (
  runtime: ReactiveProxyRuntime,
  path: readonly (string | number)[] = []
): unknown => {
  const key = path.join('\u0000');
  const cached = runtime.proxyCache.get(key);

  if (cached) {
    return cached;
  }

  const current = readPathValue(runtime.readRoot(), path);

  if (current === null || typeof current !== 'object') {
    runtime.proxyCache.set(key, current);
    return current;
  }

  const target = Array.isArray(current) ? [] : {};

  const proxy = new Proxy(target, {
    get(_target, property) {
      const raw = readPathValue(runtime.readRoot(), path);

      if (typeof property === 'symbol') {
        if (property === Symbol.iterator) {
          const snapshot = Array.isArray(raw) ? [...raw] : null;
          return snapshot
            ? snapshot[Symbol.iterator].bind(snapshot)
            : undefined;
        }
        const proto = Array.isArray(raw) ? Array.prototype : Object.prototype;
        return Reflect.get(proto, property);
      }

      if (Array.isArray(raw) && ARRAY_MUTATORS.has(property)) {
        // 数组 mutator 走整段写回：直接对当前数组路径提交新数组。
        const mutator = (raw as unknown as Record<PropertyKey, unknown>)[
          property
        ] as (...args: unknown[]) => unknown;
        return (...args: unknown[]) => {
          const list = readPathValue(runtime.readRoot(), path) as unknown[];
          const next = [...list];
          const result = mutator.apply(next, args);
          runtime.commitValue(next, path);
          return result;
        };
      }

      const nextPath = [...path, property];
      const nextValue = readPathValue(runtime.readRoot(), nextPath);

      if (typeof nextValue === 'function') {
        const owner = readPathValue(runtime.readRoot(), path);
        return (nextValue as Function).bind(owner);
      }

      if (nextValue !== null && typeof nextValue === 'object') {
        // 读到对象本身不订阅该路径的版本号：只有真正读取叶子值时才算依赖。
        return createReactiveProxy(runtime, nextPath);
      }

      runtime.trackPath(nextPath);
      return nextValue;
    },
    set(_target, property, value) {
      runtime.commitValue(value, [...path, property as string | number]);
      return true;
    },
    deleteProperty(_target, property) {
      const currentRaw = readPathValue(runtime.readRoot(), path);
      if (currentRaw === null || typeof currentRaw !== 'object') {
        return true;
      }
      const base = Array.isArray(currentRaw)
        ? ([...currentRaw] as unknown as Record<string | number, unknown>)
        : ({ ...(currentRaw as Record<string, unknown>) } as Record<
            string | number,
            unknown
          >);
      delete base[property as string | number];
      runtime.commitValue(base, path);
      return true;
    },
    has(_target, property) {
      runtime.trackPath(path);
      const raw = readPathValue(runtime.readRoot(), path);
      return raw !== null && typeof raw === 'object'
        ? property in (raw as object)
        : false;
    },
    ownKeys() {
      runtime.trackPath(path);
      const raw = readPathValue(runtime.readRoot(), path);
      return raw !== null && typeof raw === 'object'
        ? Reflect.ownKeys(raw as object)
        : [];
    },
    getOwnPropertyDescriptor(_target, property) {
      if (typeof property === 'symbol') {
        return undefined;
      }

      const raw = readPathValue(runtime.readRoot(), path);

      if (Array.isArray(raw) && property === 'length') {
        return {
          configurable: false,
          enumerable: false,
          value: raw.length,
          writable: true,
        };
      }

      if (
        raw === null ||
        typeof raw !== 'object' ||
        !(property in (raw as object))
      ) {
        return undefined;
      }

      runtime.trackPath([...path, property as string]);

      return {
        configurable: true,
        enumerable: true,
        writable: true,
        value: (raw as Record<PropertyKey, unknown>)[property],
      };
    },
    getPrototypeOf() {
      return Array.isArray(readPathValue(runtime.readRoot(), path))
        ? Array.prototype
        : Object.prototype;
    },
  });

  runtime.proxyCache.set(key, proxy);
  return proxy;
};

/** 沿路径浅拷贝的不可变更新：只重建变更链路上的容器。 */
export const applyPathValue = (
  current: unknown,
  path: readonly (string | number)[],
  nextValue: unknown
): unknown => {
  if (path.length === 0) {
    return nextValue;
  }

  const [head, ...tail] = path;
  const base = (
    Array.isArray(current)
      ? [...current]
      : current && typeof current === 'object'
        ? { ...(current as Record<string, unknown>) }
        : {}
  ) as Record<string | number, unknown>;

  base[head] = applyPathValue(base[head], tail, nextValue);
  return base;
};
