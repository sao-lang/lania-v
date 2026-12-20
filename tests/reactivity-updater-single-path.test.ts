// @vitest-environment jsdom

import { describe, expect, it } from 'vitest';

import { ReactiveElement, SimpleUpdater, TextSlot } from '@lania-v/runtime';
import { signal } from '@lania-v/runtime/reactivity';
import { Scheduler } from '@lania-v/runtime/internal';

const flushMicrotasks = async (times = 3): Promise<void> => {
  for (let index = 0; index < times; index += 1) {
    await Promise.resolve();
  }
};

/**
 * 契约（2026-12-20）：
 * signal 驱动只有一条路径——updater 的 job；组件级 requestUpdate 不再由 signal 触发。
 * 一次 signal.set 不允许带来额外的组件级 flush / 全量 updater 遍历。
 */
describe('reactivity single update path', () => {
  it('a signal write does not trigger component-level requestUpdate', async () => {
    class SinglePathElement extends ReactiveElement {
      static tagName = 'single-path-element';

      readonly count = signal(0);

      requestUpdateCalls = 0;

      computes = 0;

      requestUpdate(
        name?: string,
        previous?: unknown,
        current?: unknown
      ): void {
        this.requestUpdateCalls += 1;
        super.requestUpdate(name, previous, current);
      }

      protected _renderAndMount(): void {
        const slot = this.registerSlot(
          new TextSlot(document.createTextNode(''), 0)
        );
        const updater = new SimpleUpdater(
          () => {
            this.computes += 1;
            return this.count.value;
          },
          slot,
          'normal',
          this._scheduler,
          this._slotTable
        );
        updater.deps.add(this.count);
        this.registerRuntimeUpdater(updater);
        updater.run();
      }
    }

    customElements.define('single-path-element', SinglePathElement);

    const element = document.createElement(
      'single-path-element'
    ) as SinglePathElement;
    document.body.appendChild(element);
    await flushMicrotasks();

    const requestUpdateAfterMount = element.requestUpdateCalls;
    const computesAfterMount = element.computes;

    element.count.value = 1;
    await flushMicrotasks();

    // 只有 updater 的 job 被执行，不触发组件级 requestUpdate / 额外遍历。
    expect(element.requestUpdateCalls).toBe(requestUpdateAfterMount);
    expect(element.computes).toBe(computesAfterMount + 1);

    element.remove();
  });

  it('scheduler.tick resolves only after updater job ran', async () => {
    const scheduler = new Scheduler();
    const count = signal(0, scheduler);
    const slot = new TextSlot(document.createTextNode(''), 0);
    const observed: number[] = [];

    const updater = new SimpleUpdater(
      () => {
        observed.push(count.value);
        return count.value;
      },
      slot,
      'normal',
      scheduler
    );
    updater.deps.add(count);
    updater.attach();
    updater.run();
    expect(observed).toEqual([0]);

    count.value = 1;
    await scheduler.tick();
    expect(observed).toEqual([0, 1]);

    updater.detach();
  });
});
