/**
 * 响应式核心的内部入口。
 *
 * 编译器产物、runtime 集成层与 reactive() 使用的底层能力；
 * 不属于普通业务 API，不进入公共 reactivity 入口。
 */
export {
  createComputedAccessor,
  signal,
  computed,
  effect,
  watch,
  getSignalDebugId,
  getSignalUpdaters,
  isSignal,
  isTracking,
  linkTrackedSignals,
  trackSignals,
  untrack,
  writeSignal,
  SIGNAL_COMMIT,
  SIGNAL_DEBUG_ID,
  SIGNAL_UPDATERS,
  type ComputedAccessor,
  type ReadonlySignal,
  type Signal,
  type SignalSource,
} from './signal';
export {
  applyPathValue,
  createPathView,
  readPathValue,
  type PathViewRuntime,
} from './path-view';
export {
  reactive,
  isReactive,
  toRaw,
  snapshot,
  hydrate,
  type Reactive,
  type ReactivePathSegment,
  type ReactiveSetter,
  type ReactiveUpdater,
} from './reactive';
export {
  batch,
  defaultScheduler,
  Scheduler,
  getSignalPriority,
  HIGH,
  IMMEDIATE,
  IDLE,
  LOW,
  NORMAL,
  schedule,
  scheduleEffect,
  scheduleLifecycle,
  scheduleSignal,
  type Job,
  type JobPriority,
  type SchedulerPriority,
} from './scheduler';
export {
  createScope,
  getOwner,
  onCleanup,
  onOwnerCleanup,
  runWithOwner,
  type Owner,
  type Scope,
} from './owner';
