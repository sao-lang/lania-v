/**
 * 运行时调度器。
 *
 * - 把信号变更 / 生命周期 / 副作用统一排队，避免同步级联抖动；
 * - 按优先级分桶（immediate/high/normal/low/idle），在微任务中批量 flush；
 * - 时序：普通 job 先于 lifecycle/effect；flush 期间新增任务进入下一轮；
 * - tick() 等待一次稳定 flush 结束。
 */
import { emitSchedulerDebugEvent, isDevEnvironment } from './debug';

export type Job = () => void;
export type SchedulerPriority =
  'immediate' | 'high' | 'normal' | 'low' | 'idle';
export type JobPriority = SchedulerPriority;

export const IMMEDIATE: SchedulerPriority = 'immediate';
export const HIGH: SchedulerPriority = 'high';
export const NORMAL: SchedulerPriority = 'normal';
export const LOW: SchedulerPriority = 'low';
export const IDLE: SchedulerPriority = 'idle';

const PRIORITY_ORDER: SchedulerPriority[] = [
  IMMEDIATE,
  HIGH,
  NORMAL,
  LOW,
  IDLE,
];

/** signal 写入时的默认优先级（transition 已删除，恒为 normal）。 */
export const getSignalPriority = (): SchedulerPriority => NORMAL;

export class Scheduler {
  private readonly queue = new Map<SchedulerPriority, Set<Job>>(
    PRIORITY_ORDER.map((priority) => [priority, new Set<Job>()])
  );
  private readonly lifecycleQueue = new Set<Job>();
  private readonly effectQueue = new Set<Job>();
  private scheduled = false;
  private isFlushing = false;
  private batchDepth = 0;
  private readonly tickResolvers = new Set<() => void>();
  private pendingJobs = 0;

  schedule(job: Job, priority: SchedulerPriority = NORMAL): void {
    const bucket = this.queue.get(priority);

    if (bucket) {
      const sizeBefore = bucket.size;
      bucket.add(job);

      if (bucket.size !== sizeBefore) {
        this.pendingJobs += 1;
      }
    }

    if (isDevEnvironment()) {
      emitSchedulerDebugEvent({
        type: 'schedule',
        priority,
        queueSize: this.pendingJobs,
      });
    }

    this.ensureScheduled();
  }

  scheduleSignal(job: Job, priority: SchedulerPriority = NORMAL): void {
    this.schedule(job, priority);
  }

  scheduleLifecycle(job: Job, priority: SchedulerPriority = HIGH): void {
    const sizeBefore = this.lifecycleQueue.size;
    this.lifecycleQueue.add(job);

    if (this.lifecycleQueue.size !== sizeBefore) {
      this.pendingJobs += 1;
    }

    if (isDevEnvironment()) {
      emitSchedulerDebugEvent({
        type: 'schedule-lifecycle',
        priority,
        queueSize: this.pendingJobs,
      });
    }

    this.ensureScheduled();
  }

  scheduleEffect(job: Job, _priority: SchedulerPriority = LOW): void {
    const sizeBefore = this.effectQueue.size;
    this.effectQueue.add(job);

    if (this.effectQueue.size !== sizeBefore) {
      this.pendingJobs += 1;
    }

    if (isDevEnvironment()) {
      emitSchedulerDebugEvent({
        type: 'schedule-effect',
        priority: LOW,
        queueSize: this.pendingJobs,
      });
    }

    this.ensureScheduled();
  }

  flush(): void {
    if (this.isFlushing) {
      return;
    }

    this.scheduled = false;
    this.isFlushing = true;

    if (isDevEnvironment()) {
      emitSchedulerDebugEvent({
        type: 'flush-start',
        queueSize: this.pendingJobs,
      });
    }

    try {
      while (this.hasQueuedJobs()) {
        for (const priority of PRIORITY_ORDER) {
          const priorityQueue = this.queue.get(priority);

          if (!priorityQueue || priorityQueue.size === 0) {
            continue;
          }

          const jobs = [...priorityQueue];
          priorityQueue.clear();
          this.pendingJobs -= jobs.length;

          for (const job of jobs) {
            job();
          }
        }

        if (this.lifecycleQueue.size > 0) {
          const lifecycleJobs = [...this.lifecycleQueue];
          this.lifecycleQueue.clear();
          this.pendingJobs -= lifecycleJobs.length;

          for (const job of lifecycleJobs) {
            job();
          }
        }

        if (this.effectQueue.size > 0) {
          const effectJobs = [...this.effectQueue];
          this.effectQueue.clear();
          this.pendingJobs -= effectJobs.length;

          for (const job of effectJobs) {
            job();
          }
        }
      }
    } finally {
      this.isFlushing = false;

      if (isDevEnvironment()) {
        emitSchedulerDebugEvent({
          type: 'flush-end',
          queueSize: this.pendingJobs,
        });
      }

      this.ensureScheduled();
      this.resolveTicksIfIdle();
    }
  }

  batch<T>(fn: () => T): T {
    this.batchDepth += 1;

    try {
      return fn();
    } finally {
      this.batchDepth -= 1;
      this.ensureScheduled();
    }
  }

  get size(): number {
    return this.pendingJobs;
  }

  tick(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.tickResolvers.add(resolve);

      if (!this.isFlushing && !this.hasQueuedJobs()) {
        queueMicrotask(() => this.resolveTicksIfIdle());
        return;
      }

      this.ensureScheduled();
    });
  }

  private hasQueuedJobs(): boolean {
    return this.pendingJobs > 0;
  }

  private ensureScheduled(): void {
    if (
      this.batchDepth > 0 ||
      this.scheduled ||
      this.isFlushing ||
      !this.hasQueuedJobs()
    ) {
      return;
    }

    this.scheduled = true;
    queueMicrotask(() => this.flush());
  }

  private resolveTicksIfIdle(): void {
    if (
      this.isFlushing ||
      this.hasQueuedJobs() ||
      this.tickResolvers.size === 0
    ) {
      return;
    }

    const resolvers = [...this.tickResolvers];
    this.tickResolvers.clear();

    for (const resolve of resolvers) {
      resolve();
    }
  }
}

export const defaultScheduler = new Scheduler();

export const schedule = (job: Job): void => {
  defaultScheduler.schedule(job);
};

export const scheduleSignal = (
  job: Job,
  priority: SchedulerPriority = NORMAL
): void => {
  defaultScheduler.scheduleSignal(job, priority);
};

export const scheduleLifecycle = (
  job: Job,
  priority: SchedulerPriority = HIGH
): void => {
  defaultScheduler.scheduleLifecycle(job, priority);
};

export const scheduleEffect = (job: Job): void => {
  defaultScheduler.scheduleEffect(job);
};

export const batch = <T>(fn: () => T): T => defaultScheduler.batch(fn);

export const tick = (): Promise<void> => defaultScheduler.tick();
