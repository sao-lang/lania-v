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

// 函数组件绑定视图与 props 快照：编译器产物改写目标（`bindProps()` 零参调用
// 会被重写为 `createBoundProps(this.props)`），业务代码请使用 `bindProps()` 等公共 API。
export {
  createBoundProps,
  createBoundHandlers,
  createComponentPropsSnapshot,
} from '../component/host/function-component';
// 渲染值节点收集：仅被增强组件内部链（KeepAlive）消费。
export { createValueFromNodes } from '../component/renderable';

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
  type Reactive,
  type ReactivePathSegment,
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
