/**
 * `@lania-v/runtime/reactivity` 公共入口。
 *
 * 只暴露用户原语；编译器契约与运行时集成走 `@lania-v/runtime/internal`。
 */
export { batch, tick } from '../reactivity/scheduler';
export { onCleanup } from '../reactivity/owner';
export {
  createEffect,
  createMemo,
  createSignal,
  isSignal,
  readonly,
  untrack,
  watch,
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
