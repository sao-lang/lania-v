import { describe, expect, it } from 'vitest';

import { batch } from '@lania-v/runtime/reactivity';
import { Scheduler } from '@lania-v/runtime/internal';
import { signal } from '@lania-v/runtime/reactivity';
import {
  createComputedAccessor,
  getSignalUpdaters,
} from '@lania-v/runtime/internal';

const flushMicrotasks = async (times = 1): Promise<void> => {
  for (let index = 0; index < times; index += 1) {
    await Promise.resolve();
  }
};

describe('signal', () => {
  it('short-circuits when Object.is reports no change', async () => {
    const scheduler = new Scheduler();
    const s = signal(1, scheduler);
    let calls = 0;

    getSignalUpdaters(s).add(() => {
      calls += 1;
    });

    s.value = 1;
    await flushMicrotasks();

    expect(calls).toBe(0);
  });

  it('coalesces multiple writes into one scheduled updater run', async () => {
    const scheduler = new Scheduler();
    const s = signal(0, scheduler);
    const values: number[] = [];
    const job = () => {
      values.push(s.value);
    };

    getSignalUpdaters(s).add(job);
    s.value = 1;
    s.value = 2;
    await flushMicrotasks();

    expect(values).toEqual([2]);
  });

  it('merges multiple signal writes inside batch', async () => {
    const s = signal(0);
    const values: number[] = [];

    getSignalUpdaters(s).add(() => {
      values.push(s.value);
    });

    batch(() => {
      s.value = 1;
      s.value = 2;
    });

    await flushMicrotasks();

    expect(values).toEqual([2]);
  });

  it('maintains updater add/delete semantics after compact storage expansion', async () => {
    const scheduler = new Scheduler();
    const s = signal(0, scheduler);
    const calls: number[] = [];
    const jobs = Array.from({ length: 12 }, (_, index) => {
      return () => {
        calls.push(index);
      };
    });

    jobs.forEach((job) => {
      getSignalUpdaters(s).add(job);
    });
    getSignalUpdaters(s).delete(jobs[3]!);
    getSignalUpdaters(s).delete(jobs[8]!);
    s.value = 1;
    await flushMicrotasks();

    expect(calls).toHaveLength(10);
    expect(calls).not.toContain(3);
    expect(calls).not.toContain(8);
    expect(getSignalUpdaters(s).size).toBe(10);
  });
});

describe('createComputedAccessor', () => {
  it('recomputes on every read and exposes the same .value shape as a signal', () => {
    const count = signal(1);
    const doubled = createComputedAccessor(() => count.value * 2);

    expect(typeof doubled.value).toBe('number');
    expect(doubled.value).toBe(2);
    expect(doubled.peek()).toBe(2);

    count.value = 3;

    // 编译产物依赖静态注入的订阅，句柄本身不缓存，因此读到的永远是最新值。
    expect(doubled.value).toBe(6);
    expect(doubled.peek()).toBe(6);
  });
});
