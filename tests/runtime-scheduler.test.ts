import { describe, expect, it } from 'vitest';

import { tick } from '@lania-v/runtime/reactivity';
import { HIGH, LOW, Scheduler, schedule } from '@lania-v/runtime/internal';

const flushMicrotasks = async (times = 1): Promise<void> => {
  for (let index = 0; index < times; index += 1) {
    await Promise.resolve();
  }
};

describe('Scheduler', () => {
  it('dedupes the same job in one microtask', async () => {
    const scheduler = new Scheduler();
    let calls = 0;
    const job = () => {
      calls += 1;
    };

    scheduler.schedule(job);
    scheduler.schedule(job);
    await flushMicrotasks();

    expect(calls).toBe(1);
  });

  it('flushes once after batch completes', async () => {
    const scheduler = new Scheduler();
    const calls: string[] = [];

    scheduler.batch(() => {
      scheduler.schedule(() => {
        calls.push('first');
      });
      scheduler.schedule(() => {
        calls.push('second');
      });
    });

    expect(calls).toEqual([]);
    await flushMicrotasks();
    expect(calls).toEqual(['first', 'second']);
  });

  it('drains jobs scheduled during an active flush', async () => {
    const scheduler = new Scheduler();
    const calls: string[] = [];

    scheduler.schedule(() => {
      calls.push('outer');
      scheduler.schedule(() => {
        calls.push('inner');
      });
    });

    await flushMicrotasks();

    expect(calls).toEqual(['outer', 'inner']);
  });

  it('runs higher priority jobs before lower priority jobs', async () => {
    const scheduler = new Scheduler();
    const calls: string[] = [];

    scheduler.schedule(() => {
      calls.push('low');
    }, LOW);
    scheduler.schedule(() => {
      calls.push('high');
    }, HIGH);

    await flushMicrotasks();

    expect(calls).toEqual(['high', 'low']);
  });

  it('flushes lifecycle jobs before effect tail jobs', async () => {
    const scheduler = new Scheduler();
    const calls: string[] = [];

    scheduler.scheduleLifecycle(() => {
      calls.push('lifecycle');
    });
    scheduler.scheduleEffect(() => {
      calls.push('effect');
    });

    await flushMicrotasks();

    expect(calls).toEqual(['lifecycle', 'effect']);
  });

  it('waits for the current scheduler flush with tick', async () => {
    const scheduler = new Scheduler();
    const calls: string[] = [];

    const flushed = scheduler.tick();
    scheduler.schedule(() => {
      calls.push('job');
    });

    await flushed;

    expect(calls).toEqual(['job']);
  });

  it('exposes a default scheduler tick helper', async () => {
    const calls: string[] = [];

    schedule(() => {
      calls.push('default');
    });

    await tick();

    expect(calls).toEqual(['default']);
  });
});
