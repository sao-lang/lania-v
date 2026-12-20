/**
 * 汇总运行时内部入口。
 *
 * 这些导出主要供编译器产物或高级集成层访问，不面向普通业务层直接使用。
 */
export type {
  BoundaryContextHost,
  BoundaryHost,
  ErrorBoundaryHost,
  LazyBoundaryHost,
  SuspenseBoundaryHost,
} from '../component/lifecycle/boundary-host';
export {
  createBoundaryHost,
  createErrorBoundaryHost,
  createLazyBoundaryHost,
  createSuspenseBoundaryHost,
  readContextBoundaryHost,
} from '../component/lifecycle/boundary-host';
export type {
  DomHostBlockRecord,
  DomHostOwner,
  DomHostRemovedBlockHandoff,
  DomHostTarget,
  RuntimeScope,
  RuntimeScopeHost,
} from '../component/host/function-component';
export {
  DOM_HOST_SYMBOL,
  getCurrentDomHostTarget,
  getCurrentRuntimeScope,
  getDomHostRedirect,
  registerDomHostRedirect,
  withComponentProps,
  withContextHost,
  withRuntimeScope,
  withDomHost,
} from '../component/host/function-component';

// 响应式内部能力：编译器产物与 store 集成层使用，不属于用户 API。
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
  applyPathValue,
  createPathView,
  readPathValue,
  reactive,
  isReactive,
  toRaw,
  snapshot,
  hydrate,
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
  type ComputedAccessor,
  type Job,
  type JobPriority,
  type PathViewRuntime,
  type Reactive,
  type ReactivePathSegment,
  type ReactiveSetter,
  type ReactiveUpdater,
  type ReadonlySignal,
  type SchedulerPriority,
  type Signal,
  type SignalSource,
} from '../reactivity/internal';

export {
  createScope,
  getOwner,
  onCleanup,
  onOwnerCleanup,
  runWithOwner,
  type Owner,
  type Scope,
} from '../reactivity/owner';
