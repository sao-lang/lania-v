// @vitest-environment jsdom

import { describe, expect, it } from 'vitest';

import { Scheduler } from '@lania-v/runtime/internal';
import { signal } from '@lania-v/runtime/reactivity';
import { IfSlot, TextSlot } from '@lania-v/runtime';
import {
  ConditionUpdater,
  EffectUpdater,
  MultiSlotUpdater,
  SimpleUpdater,
} from '@lania-v/runtime';

const flushMicrotasks = async (times = 1): Promise<void> => {
  for (let index = 0; index < times; index += 1) {
    await Promise.resolve();
  }
};

describe('SimpleUpdater', () => {
  it('writes computed output into its slot', () => {
    const slot = new TextSlot(document.createTextNode(''), 0);
    const updater = new SimpleUpdater(() => 'value', slot);

    updater.run();

    expect(slot.node.data).toBe('value');
  });

  it('attaches to signals and reacts through the scheduler', async () => {
    const scheduler = new Scheduler();
    const s = signal(1, scheduler);
    const slot = new TextSlot(document.createTextNode(''), 0);
    const updater = new SimpleUpdater(() => s.value, slot);

    updater.deps.add(s);
    updater.attach();
    s.value = 5;
    await flushMicrotasks();

    expect(slot.node.data).toBe('5');

    updater.detach();
    s.value = 9;
    await flushMicrotasks();

    expect(slot.node.data).toBe('5');
  });

  it('marks dirty on signal notify and clears it after run', async () => {
    const scheduler = new Scheduler();
    const s = signal(1, scheduler);
    const slot = new TextSlot(document.createTextNode(''), 0);
    const updater = new SimpleUpdater(() => s.value, slot, 'normal', scheduler);

    updater.deps.add(s);
    updater.attach();
    // 写入经微任务调度；job 执行（markDirty + run）也发生在同一微任务里，
    // 因此这里只能观察最终结果：值已提交、脏位已清。
    s.value = 2;
    await flushMicrotasks();

    expect(slot.node.data).toBe('2');
    expect(updater.dirty).toBe(false);
  });
});

describe('MultiSlotUpdater', () => {
  it('writes one computed value into multiple slots', () => {
    const first = new TextSlot(document.createTextNode(''), 0);
    const second = new TextSlot(document.createTextNode(''), 1);
    const updater = new MultiSlotUpdater(() => 'shared', [first, second]);

    updater.run();

    expect(first.node.data).toBe('shared');
    expect(second.node.data).toBe('shared');
  });
});

describe('ConditionUpdater', () => {
  it('commits boolean conditions into IfSlot', () => {
    const host = document.createElement('div');
    const anchor = document.createComment('if');
    host.appendChild(anchor);
    const slot = new IfSlot(
      anchor,
      () => {
        const span = document.createElement('span');
        span.textContent = 'Ready';
        return span;
      },
      0
    );
    const updater = new ConditionUpdater(() => true, slot);

    updater.run();
    expect(host.textContent).toBe('Ready');
  });
});

describe('EffectUpdater', () => {
  it('runs as an effect-tail updater through scheduler', async () => {
    const scheduler = new Scheduler();
    const calls: string[] = [];
    const s = signal(0, scheduler);
    const updater = new EffectUpdater(
      () => {
        calls.push(`effect:${s.value}`);
      },
      'low',
      scheduler
    );

    updater.deps.add(s);
    updater.attach();
    s.value = 3;
    await flushMicrotasks();

    expect(calls).toEqual(['effect:3']);
  });
});
