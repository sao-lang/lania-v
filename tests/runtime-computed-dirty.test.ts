import { describe, expect, it } from 'vitest';

import { computed, effect, signal, tick } from '@lania-v/runtime/reactivity';

/**
 * computed 的 dirty 语义（2026-12-20 契约 P3）：
 * - 创建时不求值（懒）；首次读取才计算
 * - 依赖未变化时重复读取命中缓存，不重算
 * - 依赖变化后标记 dirty；未读取前不重算（懒）
 * - 结果不变时下游不传播
 */
describe('computed dirty tracking', () => {
  it('does not compute on creation', () => {
    const count = signal(1);
    let runs = 0;
    const doubled = computed(() => {
      runs += 1;
      return count.value * 2;
    });

    expect(runs).toBe(0);
    expect(doubled.value).toBe(2);
    expect(runs).toBe(1);
  });

  it('caches reads until a dependency changes', async () => {
    const count = signal(1);
    let runs = 0;
    const doubled = computed(() => {
      runs += 1;
      return count.value * 2;
    });

    expect(doubled.value).toBe(2);
    expect(doubled.value).toBe(2);
    expect(doubled.value).toBe(2);
    expect(runs).toBe(1);

    count.value = 4;
    await tick();

    expect(doubled.value).toBe(8);
    expect(doubled.value).toBe(8);
    expect(runs).toBe(2);
  });

  it('recomputes lazily: changing a dependency does not compute until read', async () => {
    const count = signal(1);
    let runs = 0;
    const doubled = computed(() => {
      runs += 1;
      return count.value * 2;
    });

    expect(doubled.value).toBe(2);
    expect(runs).toBe(1);

    count.value = 5;
    await tick();
    // 未读取前不应重算（懒求值）。
    expect(runs).toBe(1);

    expect(doubled.value).toBe(10);
    expect(runs).toBe(2);
  });

  it('does not propagate when the computed result is unchanged', async () => {
    const count = signal(1);
    const parity = computed(() => count.value % 2);
    const seen: number[] = [];

    const stop = effect(() => {
      seen.push(parity.value);
    });
    expect(seen).toEqual([1]);

    count.value = 3;
    await tick();

    // effect 由 state 唤醒一次；重算后 parity 仍是 1，writeSignal 被 Object.is 短路，
    // 因此下游不会再被通知（不会出现第三次运行）。
    expect(seen).toEqual([1, 1]);
    stop();
  });
});
