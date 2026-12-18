import { describe, expect, it } from 'vitest';

import {
  createSignal,
  watch,
  type WatchStopHandle,
} from '@lania-v/runtime/reactivity';
import { type Scheduler } from '@lania-v/runtime/internal';

const flush = async (times = 3): Promise<void> => {
  for (let index = 0; index < times; index += 1) {
    await Promise.resolve();
  }
};

describe('watch options', () => {
  it('runs the callback immediately when immediate is true', async () => {
    const count = createSignal(1);
    const events: Array<[number, number | undefined]> = [];

    watch(
      count,
      (current, previous) => {
        events.push([current, previous]);
      },
      { immediate: true }
    );

    expect(events).toEqual([[1, undefined]]);

    count.value = 2;
    await flush();
    expect(events).toEqual([
      [1, undefined],
      [2, 1],
    ]);
  });

  it('does not run immediately by default', async () => {
    const count = createSignal(1);
    const events: number[] = [];

    watch(count, (current) => {
      events.push(current);
    });

    expect(events).toEqual([]);

    count.value = 2;
    await flush();
    expect(events).toEqual([2]);
  });

  it('accepts a scheduler as the fourth argument', async () => {
    const count = createSignal(0);
    const scheduled: string[] = [];
    const scheduler: Scheduler = {
      scheduleEffect(job) {
        scheduled.push('effect');
        job();
      },
    } as Scheduler;
    let stop: WatchStopHandle;

    stop = watch(
      count,
      (current) => {
        scheduled.push(`value:${current}`);
      },
      { immediate: true },
      scheduler
    );

    count.value = 1;
    await flush();

    expect(scheduled).toEqual(['value:0', 'effect', 'value:1']);
    stop();
  });
});
