import { describe, expect, it } from 'vitest';

import * as reactivity from '@lania-v/runtime/reactivity';

/**
 * Signal API 新名（2026-12-20 契约）：
 * - 新名：signal / computed / effect
 * - 旧名已移除（破坏性变更，随 0.1.0 一同发布）
 */
describe('reactivity public names', () => {
  it('exposes signal / computed / effect', () => {
    expect(typeof reactivity.signal).toBe('function');
    expect(typeof reactivity.computed).toBe('function');
    expect(typeof reactivity.effect).toBe('function');
  });

  it('signal() creates a writable signal with .value', async () => {
    const count = reactivity.signal(0);
    const seen: number[] = [];
    const stop = reactivity.effect(() => {
      seen.push(count.value);
    });

    count.value = 1;
    await reactivity.tick();
    expect(seen).toEqual([0, 1]);

    stop();
    count.value = 2;
    await reactivity.tick();
    expect(seen).toEqual([0, 1]);
  });

  it('computed() derives from signals', async () => {
    const count = reactivity.signal(2);
    const doubled = reactivity.computed(() => count.value * 2);
    expect(doubled.value).toBe(4);

    count.value = 5;
    await reactivity.tick();
    expect(doubled.value).toBe(10);
  });

  it('effect() runs immediately and re-runs on dependency change', async () => {
    const count = reactivity.signal(0);
    const runs: number[] = [];
    const stop = reactivity.effect(() => {
      runs.push(count.value);
    });
    expect(runs).toEqual([0]);

    count.value = 1;
    await reactivity.tick();
    expect(runs).toEqual([0, 1]);
    stop();
  });

  it('removes the deprecated aliases from the public surface', () => {
    expect('createSignal' in reactivity).toBe(false);
    expect('createMemo' in reactivity).toBe(false);
    expect('createEffect' in reactivity).toBe(false);
  });
});
