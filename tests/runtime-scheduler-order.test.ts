import { describe, expect, it } from 'vitest';

import { Scheduler } from '@lania-v/runtime/internal';

const flushMicrotasks = async (times = 1): Promise<void> => {
  for (let index = 0; index < times; index += 1) {
    await Promise.resolve();
  }
};

/**
 * 契约（2026-12-20）：同一轮 flush 的固定阶段顺序——
 * priority 桶（immediate/high/normal/low/idle）→ lifecycle → effect。
 * 生命周期任务不能插在普通 signal 解析之前。
 */
describe('scheduler flush order contract', () => {
  it('runs signal jobs before lifecycle and effect tail jobs', async () => {
    const scheduler = new Scheduler();
    const calls: string[] = [];

    scheduler.scheduleSignal(() => {
      calls.push('signal');
    });
    scheduler.scheduleLifecycle(() => {
      calls.push('lifecycle');
    });
    scheduler.scheduleEffect(() => {
      calls.push('effect');
    });

    await flushMicrotasks();

    expect(calls).toEqual(['signal', 'lifecycle', 'effect']);
  });

  it('keeps effect jobs last even when scheduled early', async () => {
    const scheduler = new Scheduler();
    const calls: string[] = [];

    scheduler.scheduleEffect(() => {
      calls.push('effect');
    });
    scheduler.scheduleLifecycle(() => {
      calls.push('lifecycle');
    });
    scheduler.scheduleSignal(() => {
      calls.push('signal');
    });

    await flushMicrotasks();

    expect(calls).toEqual(['signal', 'lifecycle', 'effect']);
  });
});
