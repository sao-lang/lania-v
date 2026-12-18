/**
 * 路径级只读视图（内部工具）。
 *
 * 由 `@lania-v/store` 的 createStore 使用：读取对象字段时按路径登记订阅，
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
      runtime.trackPath(nextPath);
      const nextValue = readPathValue(runtime.readRoot(), nextPath);

      if (typeof nextValue === 'function') {
        const owner = readPathValue(runtime.readRoot(), path);
        return (nextValue as Function).bind(owner);
      }

      if (nextValue !== null && typeof nextValue === 'object') {
        return createPathView(runtime, nextPath);
      }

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

const readonlyCache = new WeakMap<object, object>();

export const freezeDeep = <T>(value: T): T => {
  if (value === null || typeof value !== 'object') {
    return value;
  }

  const target = value as object;
  const cached = readonlyCache.get(target);

  if (cached) {
    return cached as T;
  }

  readonlyCache.set(target, target);

  if (!Object.isExtensible(target)) {
    return target as T;
  }

  for (const key of Reflect.ownKeys(target)) {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);

    if (descriptor && 'value' in descriptor) {
      freezeDeep(descriptor.value as unknown);
    }
  }

  return Object.freeze(target) as T;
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
