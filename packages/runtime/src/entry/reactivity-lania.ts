/**
 * `.lania.*` 文件专用的 reactivity 类型入口。
 *
 * `.lania.*` 中信号工厂可以省略 `.value` 直接读写，编译器在编译期把裸读写
 * 改写为 `.value` 访问；因此类型层面也必须让 `signal` / `computed`
 * 返回裸值 `T`，否则 `count + 1`、`count = 1` 会被 TS 判为类型错误。
 *
 * 运行时行为与原 `@lania-v/runtime/reactivity` 完全一致：这里只通过包别名/
 * tsconfig `paths` 给 `.lania.*` 文件提供“值化”的类型视图，普通 `.ts` 文件
 * 继续使用原入口的 `Signal<T>` / `ReadonlySignal<T>` 类型。
 */
export { batch, tick } from '../reactivity/scheduler';
export { onCleanup } from '../reactivity/owner';
export {
  isSignal,
  readonly,
  untrack,
  type ComputedAccessor,
  type EffectCallback,
  type EffectCleanup,
  type ReadonlySignal,
  type Signal,
  type SignalSource,
  type WatchCallback,
  type WatchOptions,
  type WatchSource,
  type WatchStopHandle,
} from '../reactivity/signal';

import {
  signal as signalValue,
  computed as computedValue,
  effect as effectInternal,
  watch as watchValue,
  type WatchCallback,
  type WatchOptions,
  type WatchSource,
  type WatchStopHandle,
} from '../reactivity/signal';

/**
 * `.lania.*` 内的信号：类型上表现为裸值 `T`，同时保留显式 `.value` 访问的兼容类型。
 * 编译期会把裸读写改写成 `.value` 访问；`count.value` 写法也仍然合法。
 */
export type LaniaSignal<T> = T;

export const signal = <T>(initialValue: T): LaniaSignal<T> =>
  signalValue(initialValue) as unknown as T;

export const computed = <T>(compute: () => T): LaniaSignal<T> =>
  computedValue(compute) as unknown as T;

export const effect = effectInternal;

/**
 * `.lania.*` 里 `watch(count, cb)` 的裸 source 会被编译器改写成 getter，
 * 因此类型上也允许直接传裸值 `T`（编译器负责包装成 `() => signal.value`）。
 */
export function watch<T, Immediate extends boolean = false>(
  source: T | WatchSource<T>,
  callback: WatchCallback<T, Immediate>,
  options?: WatchOptions & { immediate?: Immediate }
): WatchStopHandle;
export function watch<T>(
  sources: readonly T[],
  callback: WatchCallback<T[], boolean>,
  options?: WatchOptions
): WatchStopHandle;
export function watch(
  source: unknown,
  callback: (current: never, previous: never) => void,
  options?: WatchOptions
): WatchStopHandle {
  return watchValue(source as never, callback as never, options);
}
