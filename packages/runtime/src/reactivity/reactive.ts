/**
 * 对象状态原语（`reactive`，Vue 风格）。
 *
 * 设计定位：`signal()` 是「整值替换」语义——读一个 signal 追踪的是整个句柄。
 * 当状态是一个对象/数组、且不同读取方只关心其中部分字段时，需要「按路径惰性订阅」：
 * 读 `state.user.name` 只订阅 `user.name`，兄弟字段变化不唤醒。
 *
 * 对外 API（Vue 风格裸读写）：
 * - `const state = reactive({...})` 返回裸 Proxy，直接 `state.user.name = 'x'`；
 * - 批量写多个字段直接用标准 `Object.assign(state, {...})`：逐字段按路径提交，
 *   同步块内多次写入由调度器合并，视图只刷一次，不占用任何字段命名空间；
 * - 路径级订阅：读叶子值会订阅该路径的版本号，写入沿路径不可变提交并推进版本号；
 * - `toRaw(state)` 取回原始对象；不提供 reset/snapshot/hydrate/dispose 句柄方法。
 *
 * 内部协议（Symbol 槽，不进公共类型）：
 * - `REACTIVE_STATE`：整值 signal；
 * - `REACTIVE_PATH_VERSIONS`：路径 → 版本号 signal 注册表；
 * - `pathVersionSignal(state, path)` 是编译器生成代码取版本号 signal 的入口
 *   （经 `@lania-v/runtime/internal`），取代旧的 `state.pathVersion(...)` 句柄方法。
 *
 * 与框架既有机制的唯一耦合点：每条被读取过的路径持有一个 `signal<number>`
 * 版本号；读取时读版本号建立订阅，写入时按「祖先 + 后代」路径递增版本号。
 * 不引入新的订阅模型，也不依赖运行时自动追踪。
 */
import {
  signal,
  getSignalUpdaters,
  peekSignal,
  SIGNAL_UPDATERS,
  type Signal,
} from './signal';
import { batch } from './scheduler';
import {
  createReactiveProxy,
  applyPathValue,
  type ReactiveProxyRuntime,
} from './path-view';

export type ReactivePathSegment = string | number;
export type ReactiveUpdater = unknown | ((previous: unknown) => unknown);

/** 内部槽：整值 signal（编译器与 toRaw 经模块函数访问）。 */
export const REACTIVE_STATE: unique symbol = Symbol('lania.reactive.state');
/** 内部槽：路径版本号注册表。 */
export const REACTIVE_PATH_VERSIONS: unique symbol = Symbol(
  'lania.reactive.pathVersions'
);

export type ReactiveInternals<T> = {
  readonly [REACTIVE_STATE]: Signal<T>;
  readonly [REACTIVE_PATH_VERSIONS]: (
    path: readonly ReactivePathSegment[]
  ) => Signal<number>;
};

/** 兼容旧类型名：现在只携带 Symbol 内部槽，不含任何字符串方法。 */
export type Reactive<T> = ReactiveInternals<T>;

const isObjectLike = (value: unknown): value is Record<PropertyKey, unknown> =>
  typeof value === 'object' && value !== null;

export const isReactive = (value: unknown): value is Reactive<unknown> => {
  return (
    isObjectLike(value) &&
    REACTIVE_STATE in value &&
    REACTIVE_PATH_VERSIONS in value
  );
};

/** 取回原始对象（`reactive()` 包装前的值）。 */
export const toRaw = <T>(state: T): T => {
  if (!isReactive(state)) {
    throw new TypeError('toRaw() expects a reactive state');
  }
  return peekSignal(state[REACTIVE_STATE] as Signal<T>);
};

/**
 * 编译器依赖协议入口：取某条路径对应的版本号 signal。
 * 读取其 value 即建立路径订阅；写入时由 `bumpForPath` 递增。
 */
export const pathVersionSignal = (
  state: unknown,
  path: readonly ReactivePathSegment[]
): Signal<number> => {
  if (!isReactive(state)) {
    throw new TypeError('pathVersionSignal() expects a reactive state');
  }
  return state[REACTIVE_PATH_VERSIONS](path);
};

const isPrefix = (short: readonly string[], long: readonly string[]): boolean =>
  short.length <= long.length &&
  short.every((segment, index) => segment === long[index]);

const pathKey = (path: readonly ReactivePathSegment[]): string =>
  path.map(String).join('\u0000');

const createReactiveState = <T>(initialValue: T): Reactive<T> => {
  const stateSignal = signal<T>(initialValue);

  const pathVersions = new Map<string, Signal<number>>();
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
        version.value = peekSignal(version) + 1;
      }
    }
  };

  const proxyRuntime: ReactiveProxyRuntime = {
    readRoot: () => peekSignal(stateSignal),
    trackPath: (path) => {
      void ensureVersion(path).value;
    },
    commitValue: (nextValue, path) => {
      commit(
        applyPathValue(peekSignal(stateSignal), path, nextValue) as T,
        path
      );
    },
    proxyCache,
  };

  const commit = (next: T, path?: readonly ReactivePathSegment[]): void => {
    proxyCache.clear();
    batch(() => {
      stateSignal.value = next;
      if (path) {
        bumpForPath(path);
      } else {
        // 整棵替换：所有已注册路径都可能变化，统一递增。
        for (const version of pathVersions.values()) {
          version.value = peekSignal(version) + 1;
        }
      }
    });
  };

  /** 对象的可写代理：每次读取代理时缓存，raw 对象身份不变则复用。 */
  const getProxy = (): T => {
    const raw = peekSignal(stateSignal);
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

  const internals: ReactiveInternals<T> = {
    [REACTIVE_STATE]: stateSignal,
    [REACTIVE_PATH_VERSIONS]: (path) => ensureVersion([...path]),
  };

  // 原始值状态没有字段路径可裸读写，保留 ref 式 `.value` 读写入口。
  const handle = internals as ReactiveInternals<T> & { value?: T };
  if (!isObjectLike(initialValue)) {
    Object.defineProperty(handle, 'value', {
      configurable: true,
      get: () => stateSignal.value,
      set: (next: T) => {
        commit(next);
      },
    });
  }

  // state 本身 signal-like：watch(state, cb) 可用。
  // configurable: true 是必要的：外层代理 ownKeys 只枚举用户数据字段，
  // 按 Proxy invariant 不能省略 target 上不可配置的自有属性。
  Object.defineProperty(handle, SIGNAL_UPDATERS, {
    value: getSignalUpdaters(stateSignal),
    configurable: true,
  });

  // 对象形态：外层薄代理只透传用户字段到内部 proxy；内部协议走 Symbol 槽。
  // 不拦截任何字符串字段——用户数据可以叫 peek/reset/pathVersion 等任意名字。
  if (isObjectLike(initialValue)) {
    const proxy = getProxy() as object;
    return new Proxy(handle as object, {
      get(target, property, receiver) {
        if (
          property === REACTIVE_STATE ||
          property === REACTIVE_PATH_VERSIONS ||
          property === SIGNAL_UPDATERS
        ) {
          return Reflect.get(target, property, target);
        }
        return Reflect.get(proxy, property, receiver);
      },
      set(target, property, value, receiver) {
        if (
          property === REACTIVE_STATE ||
          property === REACTIVE_PATH_VERSIONS ||
          property === SIGNAL_UPDATERS
        ) {
          return Reflect.set(target, property, value, target);
        }
        return Reflect.set(proxy, property, value, receiver);
      },
      has(target, property) {
        if (
          property === REACTIVE_STATE ||
          property === REACTIVE_PATH_VERSIONS ||
          property === SIGNAL_UPDATERS
        ) {
          return Reflect.has(target, property);
        }
        return Reflect.has(proxy, property);
      },
      ownKeys(target) {
        const keys = Reflect.ownKeys(proxy);
        // Proxy invariant：target 上的不可配置自有键必须全部出现在结果里。
        for (const key of Reflect.ownKeys(target)) {
          const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
          if (descriptor && !descriptor.configurable && !keys.includes(key)) {
            keys.push(key);
          }
        }
        return keys;
      },
      getOwnPropertyDescriptor(target, property) {
        if (typeof property === 'symbol') {
          return Reflect.getOwnPropertyDescriptor(target, property);
        }
        const descriptor = Reflect.getOwnPropertyDescriptor(proxy, property);
        if (!descriptor) {
          // 用户通过 defineProperty 定义在 target 上的字段（如不可配置属性）。
          return Reflect.getOwnPropertyDescriptor(target, property);
        }
        // 内部 proxy 对数组 length 报 configurable:false，但外层 target 无该属性；
        // Proxy invariant 要求描述符可配置，故对外统一降为 configurable。
        return descriptor.configurable
          ? descriptor
          : { ...descriptor, configurable: true };
      },
      getPrototypeOf() {
        return Reflect.getPrototypeOf(proxy);
      },
      deleteProperty(_target, property) {
        return Reflect.deleteProperty(proxy, property);
      },
      defineProperty(target, property, descriptor) {
        // 响应式状态要求字段可配置（写入会沿路径重建对象）。不可配置定义
        // 无法同时满足内部 proxy 与外层 target 的 Proxy invariant，明确拒绝。
        if (descriptor.configurable === false) {
          return false;
        }
        // 走 set 通道提交数据（path-view 的 defineProperty 默认作用于内部
        // 空 target，不会写入 raw 状态）。
        const ok = Reflect.set(proxy, property, descriptor.value);
        if (!ok) {
          return false;
        }
        // 同步一份可配置描述到 target，满足 Proxy invariant。
        if (typeof property === 'string' && !Reflect.has(target, property)) {
          Reflect.defineProperty(target, property, {
            configurable: true,
            enumerable: descriptor.enumerable ?? false,
            value: descriptor.value,
            writable: descriptor.writable !== false,
          });
        }
        return true;
      },
    }) as Reactive<T>;
  }

  return handle as Reactive<T>;
};

/**
 * 创建一个对象状态（Vue 风格可写代理）。
 *
 * 用法：`const state = reactive({ user: { name: 'Ada' } }); state.user.name = 'Grace';`
 *
 * 对象形态返回裸 Proxy：可写字段与用户数据共用命名空间，零保留字。
 * 编译器路径订阅用 `pathVersionSignal(state, path)`（`internal` 入口）；
 * 取原始对象用 `toRaw(state)`。无 reset/snapshot/hydrate/dispose 句柄方法。
 *
 * 原始值初始值时退化为 ref 式句柄：无字段可裸读写，通过 `.value` 读写。
 */
// purity-exempt-begin: 三个重载签名与 HEAD 原签名同构，object 是对象形态的必要泛型约束
export function reactive<T extends object>(initialValue: T): T & Reactive<T>;
export function reactive<T>(initialValue: T): Reactive<T> & { value: T };
export function reactive<T>(initialValue: T): Reactive<T> {
  return createReactiveState(initialValue);
}
// purity-exempt-end
