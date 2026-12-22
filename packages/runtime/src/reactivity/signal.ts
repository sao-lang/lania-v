/**
 * 响应式 Signal 核心（类 Vue ref 语义）。
 *
 * - `signal.value` 可读可写；读取建立依赖，写入只通知，具体执行交给 Scheduler；
 * - 非追踪读取统一走内部 `peekSignal()`（`untrack` + `.value`），不进入公共类型；
 * - 订阅集合与调试编号放在 Symbol 内部槽，不进入公共类型；
 * - 对象值不再返回 Proxy 路径视图；路径级订阅由 `reactive()` 提供。
 */
import {
  defaultScheduler,
  NORMAL,
  type Job,
  type Scheduler,
} from './scheduler';
import { onOwnerCleanup } from './owner';
import { emitSignalDebugEvent, isDevEnvironment } from './debug';

/** 内部槽：编译器与 runtime 集成层通过 internal 入口访问。 */
export const SIGNAL_UPDATERS = Symbol('lania.signal.updaters');
export const SIGNAL_DEBUG_ID = Symbol('lania.signal.debugId');
export const SIGNAL_COMMIT = Symbol('lania.signal.commit');

export type Signal<T> = {
  value: T;
};

export type ReadonlySignal<T> = {
  readonly value: T;
};

type SignalInternal<T> = Signal<T> & {
  [SIGNAL_UPDATERS]: Set<Job>;
  [SIGNAL_DEBUG_ID]: number;
  [SIGNAL_COMMIT]: (next: T) => T;
};

export type SignalSource<T> = Signal<T> | ReadonlySignal<T>;
export type WatchSource<T> = SignalSource<T> | (() => T);
export type EffectCleanup = void | (() => void);
export type EffectCallback = () => EffectCleanup;
export type WatchStopHandle = () => void;
export interface WatchOptions {
  immediate?: boolean;
}
export type WatchCallback<T, Immediate extends boolean = false> = (
  current: T,
  previous: Immediate extends true ? T | undefined : T
) => void;

const isSignalObject = (value: unknown): value is SignalInternal<unknown> => {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    SIGNAL_UPDATERS in (value as object)
  );
};

export const isSignal = <T>(value: unknown): value is Signal<T> =>
  isSignalObject(value);

export const getSignalUpdaters = (value: unknown): Set<Job> => {
  if (!isSignalObject(value)) {
    throw new TypeError('Expected a signal created by signal().');
  }
  return value[SIGNAL_UPDATERS];
};

export const getSignalDebugId = (value: unknown): number => {
  if (!isSignalObject(value)) {
    throw new TypeError('Expected a signal created by signal().');
  }
  return value[SIGNAL_DEBUG_ID];
};

/** 内部写入通道：供 computed 等模块提交值。 */
export const writeSignal = <T>(signal: Signal<T>, next: T): T => {
  if (!isSignalObject(signal)) {
    throw new TypeError('Expected a signal created by signal().');
  }
  return (signal as SignalInternal<T>)[SIGNAL_COMMIT](next);
};

const trackingStack: Array<Set<Signal<any>>> = [];
const COMPACT_INDEX_THRESHOLD = 8;

class CompactJobSet<T> implements Iterable<T> {
  private items: T[] = [];
  private indexMap: Map<T, number> | null = null;

  get size(): number {
    return this.items.length;
  }

  private ensureIndexMap(): Map<T, number> | null {
    if (this.items.length < COMPACT_INDEX_THRESHOLD) {
      return this.indexMap;
    }

    if (!this.indexMap) {
      this.indexMap = new Map<T, number>();
      this.items.forEach((item, index) => {
        this.indexMap?.set(item, index);
      });
    }

    return this.indexMap;
  }

  private updateIndexMapFrom(startIndex: number): void {
    if (!this.indexMap) {
      return;
    }

    for (let index = startIndex; index < this.items.length; index += 1) {
      this.indexMap.set(this.items[index]!, index);
    }

    if (this.items.length < COMPACT_INDEX_THRESHOLD) {
      this.indexMap = null;
    }
  }

  add(value: T): this {
    if (this.has(value)) {
      return this;
    }
    this.items.push(value);
    this.ensureIndexMap()?.set(value, this.items.length - 1);
    return this;
  }

  delete(value: T): boolean {
    const indexed = this.indexMap?.get(value);
    const index = indexed ?? this.items.indexOf(value);

    if (index < 0) {
      return false;
    }

    this.items.splice(index, 1);
    this.indexMap?.delete(value);
    this.updateIndexMapFrom(index);
    return true;
  }

  has(value: T): boolean {
    return this.indexMap
      ? this.indexMap.has(value)
      : this.items.includes(value);
  }

  clear(): void {
    this.items.length = 0;
    this.indexMap?.clear();
    this.indexMap = null;
  }

  forEach(
    callbackfn: (value: T, value2: T, set: CompactJobSet<T>) => void,
    thisArg?: unknown
  ): void {
    this.items.slice().forEach((value) => {
      callbackfn.call(thisArg, value, value, this);
    });
  }

  values(): IterableIterator<T> {
    return this.items.slice()[Symbol.iterator]();
  }

  keys(): IterableIterator<T> {
    return this.values();
  }

  entries(): IterableIterator<[T, T]> {
    return this.items
      .slice()
      .map((value) => [value, value] as [T, T])
      [Symbol.iterator]();
  }

  [Symbol.iterator](): IterableIterator<T> {
    return this.values();
  }
}

const collectActiveSignal = (signal: Signal<any>): void => {
  trackingStack[trackingStack.length - 1]?.add(signal);
};

const attachJobToSignals = (signals: Iterable<Signal<any>>, job: Job): void => {
  for (const signal of signals) {
    getSignalUpdaters(signal).add(job);
  }
};

const detachJobFromSignals = (
  signals: Iterable<Signal<any>>,
  job: Job
): void => {
  for (const signal of signals) {
    getSignalUpdaters(signal).delete(job);
  }
};

export const trackSignals = <T>(
  run: () => T
): { value: T; deps: Set<Signal<any>> } => {
  const deps = new Set<Signal<any>>();
  trackingStack.push(deps);

  try {
    return { value: run(), deps };
  } finally {
    trackingStack.pop();
  }
};

export const linkTrackedSignals = (deps: Iterable<Signal<any>>): void => {
  const active = trackingStack[trackingStack.length - 1];

  if (!active) {
    return;
  }

  for (const signal of deps) {
    active.add(signal);
  }
};

export const isTracking = (): boolean => trackingStack.length > 0;

/** 非追踪读取：内部模块（computed/watch/reactive/HMR）统一从这里取当前值。 */
export const peekSignal = <T>(signal: SignalSource<T>): T =>
  untrack(() => signal.value);

export const untrack = <T>(run: () => T): T => {
  if (!isTracking()) {
    return run();
  }

  const active = trackingStack.pop();

  try {
    return run();
  } finally {
    if (active) {
      trackingStack.push(active);
    }
  }
};

let nextSignalDebugId = 1;

export const signal = <T>(
  initialValue: T,
  scheduler: Scheduler = defaultScheduler
): Signal<T> => {
  let currentValue = initialValue;
  const updaters = new CompactJobSet<Job>() as unknown as Set<Job>;
  const debugId = nextSignalDebugId++;

  const commit = (nextValue: T): T => {
    if (Object.is(currentValue, nextValue)) {
      return currentValue;
    }

    const previous = currentValue;
    currentValue = nextValue;

    if (isDevEnvironment()) {
      emitSignalDebugEvent({
        type: 'set',
        signalId: debugId,
        previous,
        current: nextValue,
      });
    }

    for (const updater of updaters) {
      scheduler.scheduleSignal(updater, NORMAL);
    }

    return currentValue;
  };

  const handle = {
    get value(): T {
      collectActiveSignal(handle as Signal<T>);
      return currentValue;
    },
    set value(next: T) {
      commit(next);
    },
    [SIGNAL_UPDATERS]: updaters,
    [SIGNAL_DEBUG_ID]: debugId,
    [SIGNAL_COMMIT]: commit,
  } as unknown as SignalInternal<T>;

  return handle as Signal<T>;
};

/** 纯类型层：运行时返回入参本身，仅把类型收窄为只读。 */
export const readonly = <T>(signal: SignalSource<T>): ReadonlySignal<T> =>
  signal as ReadonlySignal<T>;

/** 模板类 computed 的同步只读访问器（不缓存、不调度，依赖由编译产物静态注入）。 */
export interface ComputedAccessor<T> {
  readonly value: T;
}

/**
 * 同步只读访问器：每次读取重新求值。
 *
 * 仅作为编译产物的内部形态（computed 字段）使用，不对外导出为公共 API。
 */
export const createComputedAccessor = <T>(
  compute: () => T
): ComputedAccessor<T> => {
  return {
    get value(): T {
      return compute();
    },
  };
};

export const computed = <T>(
  compute: () => T,
  scheduler: Scheduler = defaultScheduler
): ReadonlySignal<T> => {
  const state = signal<T>(undefined as T, scheduler);
  let deps = new Set<Signal<any>>();
  let initialized = false;
  let dirty = true;

  /**
   * 依赖变更回调：只标记本节点脏，重算推迟到读取时（懒求值）。
   *
   * 下游的 updater/effect 通过读取 handle.value 重新求值，由 evaluate 的
   * 等值判断决定是否 writeSignal（即是否继续向下传播）。
   */
  const markDirty = () => {
    if (dirty) {
      return;
    }
    dirty = true;
    for (const updater of getSignalUpdaters(state)) {
      scheduler.scheduleSignal(updater, NORMAL);
    }
  };

  const evaluate = (): T => {
    detachJobFromSignals(deps, markDirty);
    const tracked = trackSignals(compute);
    deps = tracked.deps;
    attachJobToSignals(deps, markDirty);

    if (!initialized) {
      initialized = true;
      writeSignal(state, tracked.value);
    } else if (!Object.is(peekSignal(state), tracked.value)) {
      writeSignal(state, tracked.value);
    }

    dirty = false;
    return peekSignal(state);
  };

  const recomputeIfDirty = (): T => {
    // 首次读取才求值（懒）；之后依赖未变时命中缓存。
    if (!initialized || dirty) {
      return evaluate();
    }
    return peekSignal(state);
  };

  const handle = {
    get value(): T {
      // 读取 computed 时，让当前追踪上下文订阅 state（依赖 signal），
      // 这样 markDirty 通知 state 的 updater 时能唤醒下游 effect/updater。
      const value = recomputeIfDirty();
      collectActiveSignal(state);
      return value;
    },
  } as ReadonlySignal<T>;

  onOwnerCleanup(() => {
    detachJobFromSignals(deps, markDirty);
    deps.clear();
  });
  return handle;
};

export const effect = (
  callback: EffectCallback,
  scheduler: Scheduler = defaultScheduler
): WatchStopHandle => {
  let deps = new Set<Signal<any>>();
  let cleanup: (() => void) | undefined;

  const runEffect = () => {
    cleanup?.();
    cleanup = undefined;
    detachJobFromSignals(deps, triggerEffect);

    const tracked = trackSignals(callback);
    deps = tracked.deps;
    attachJobToSignals(deps, triggerEffect);

    if (typeof tracked.value === 'function') {
      cleanup = tracked.value;
    }
  };

  const triggerEffect = () => {
    scheduler.scheduleEffect(runEffect);
  };

  runEffect();

  const stop = () => {
    cleanup?.();
    cleanup = undefined;
    detachJobFromSignals(deps, triggerEffect);
    deps.clear();
  };

  onOwnerCleanup(stop);
  return stop;
};

const isPlainObject = (
  value: unknown
): value is Record<PropertyKey, unknown> => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const isEqual = (current: unknown, previous: unknown): boolean => {
  if (Object.is(current, previous)) {
    return true;
  }

  if (Array.isArray(current) && Array.isArray(previous)) {
    return (
      current.length === previous.length &&
      current.every((item, index) => isEqual(item, previous[index]))
    );
  }

  if (isPlainObject(current) && isPlainObject(previous)) {
    const keys = Object.keys(current);
    return (
      keys.length === Object.keys(previous).length &&
      keys.every(
        (key) =>
          Object.prototype.hasOwnProperty.call(previous, key) &&
          isEqual(current[key], (previous as Record<string, unknown>)[key])
      )
    );
  }

  return false;
};

interface NormalizedWatchSource {
  peek: () => unknown;
  subscribe: (job: Job) => void;
  unsubscribe: (job: Job) => void;
  valueCompared: boolean;
}

const normalizeWatchSource = (
  source: WatchSource<unknown>
): NormalizedWatchSource => {
  if (isSignalObject(source)) {
    const signal = source as Signal<unknown>;
    const updaters = getSignalUpdaters(signal);
    return {
      peek: () => peekSignal(signal),
      subscribe: (job) => updaters.add(job),
      unsubscribe: (job) => updaters.delete(job),
      valueCompared: false,
    };
  }

  if (typeof source !== 'function') {
    throw new TypeError(
      'watch() expects a signal or a getter function as its source.'
    );
  }

  const getter = source as () => unknown;
  let trackedDeps = new Set<Signal<any>>();
  let subscribedJob: Job | null = null;

  const syncSubscriptions = (deps: Set<Signal<any>>): void => {
    if (!subscribedJob) {
      trackedDeps = deps;
      return;
    }

    for (const dep of trackedDeps) {
      if (!deps.has(dep)) {
        getSignalUpdaters(dep).delete(subscribedJob);
      }
    }
    for (const dep of deps) {
      if (!trackedDeps.has(dep)) {
        getSignalUpdaters(dep).add(subscribedJob);
      }
    }
    trackedDeps = deps;
  };

  return {
    peek: () =>
      untrack(() => {
        const { value, deps } = trackSignals(getter);
        syncSubscriptions(deps);
        return value;
      }),
    subscribe: (job) => {
      subscribedJob = job;
      for (const dep of trackedDeps) {
        getSignalUpdaters(dep).add(job);
      }
    },
    unsubscribe: (job) => {
      for (const dep of trackedDeps) {
        getSignalUpdaters(dep).delete(job);
      }
      subscribedJob = null;
    },
    valueCompared: true,
  };
};

export function watch<T, Immediate extends boolean = false>(
  source: WatchSource<T>,
  callback: WatchCallback<T, Immediate>,
  options?: WatchOptions & { immediate?: Immediate },
  scheduler?: Scheduler
): WatchStopHandle;
export function watch<
  T extends readonly unknown[],
  Immediate extends boolean = false,
>(
  sources: { [K in keyof T]: WatchSource<T[K]> },
  callback: WatchCallback<T, Immediate>,
  options?: WatchOptions & { immediate?: Immediate },
  scheduler?: Scheduler
): WatchStopHandle;
export function watch<T>(
  source: WatchSource<T> | readonly WatchSource<unknown>[],
  callback:
    | ((current: T, previous: T | undefined) => void)
    | ((current: T[], previous: T[] | undefined) => void),
  options: WatchOptions = {},
  scheduler: Scheduler = defaultScheduler
): WatchStopHandle {
  const rawSources = Array.isArray(source) ? source : [source];
  const isMultiSource = Array.isArray(source);
  const sources = rawSources.map((entry) =>
    normalizeWatchSource(entry as WatchSource<unknown>)
  );
  const { immediate = false } = options;

  let previousValues: unknown[] = sources.map((entry) => entry.peek());

  const invoke = (
    currentValues: unknown[],
    snapshot: unknown[] | undefined
  ): void => {
    if (isMultiSource) {
      (
        callback as (
          current: unknown[],
          previous: unknown[] | undefined
        ) => void
      )(currentValues, snapshot);
      return;
    }

    (callback as (current: unknown, previous: unknown | undefined) => void)(
      currentValues[0],
      snapshot ? snapshot[0] : undefined
    );
  };

  const runWatch = () => {
    const nextValues = sources.map((entry) => entry.peek());

    if (sources.some((entry) => entry.valueCompared)) {
      const unchanged = nextValues.every((next, index) => {
        if (!sources[index]!.valueCompared) {
          return true;
        }
        const previous = previousValues[index];
        return Object.is(next, previous) || isEqual(next, previous);
      });

      if (unchanged) {
        previousValues = nextValues;
        return;
      }
    }

    const snapshot = previousValues;
    previousValues = nextValues;
    invoke(nextValues, snapshot);
  };

  const scheduleWatch = () => {
    scheduler.scheduleEffect(runWatch);
  };

  for (const entry of sources) {
    entry.subscribe(scheduleWatch);
  }

  if (immediate) {
    invoke(
      sources.map((entry) => entry.peek()),
      undefined
    );
  }

  const stop = () => {
    for (const entry of sources) {
      entry.unsubscribe(scheduleWatch);
    }
  };

  onOwnerCleanup(stop);
  return stop;
}
