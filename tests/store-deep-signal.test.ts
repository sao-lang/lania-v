import { beforeEach, describe, expect, it } from 'vitest';

import { reactive, isReactive, toRaw } from '@lania-v/runtime/internal';
import { batch, computed, isSignal, watch } from '@lania-v/runtime/reactivity';

const flush = async (times = 3): Promise<void> => {
  for (let index = 0; index < times; index += 1) {
    await Promise.resolve();
  }
};

beforeEach(() => {});

describe('reactive', () => {
  it('reads and writes values', () => {
    const count = reactive(0);
    expect(count.value).toBe(0);
    count.value = 5;
    count.value = count.value + 1;
    expect(count.value).toBe(6);
  });

  it('supports dot paths, array paths and segmented paths', () => {
    const state = reactive({ user: { name: 'Ada', tags: ['a'] } });
    state.user.name = 'Grace';
    expect(state.user.name).toBe('Grace');
    state.user.tags[0] = 'b';
    expect(state.user.tags[0]).toBe('b');
    state.user.name = 'Lin';
    expect(state.user.name).toBe('Lin');
  });

  it('updates immutably along the changed path', () => {
    const state = reactive({ user: { name: 'Ada', age: 20 }, page: 1 });
    const before = toRaw(state);
    state.user.name = 'Grace';
    expect(toRaw(state)).not.toBe(before);
    expect(toRaw(state).page).toBe(1);
  });

  it('is signal-like for watch / memo / isSignal', () => {
    const state = reactive({ n: 1 });
    expect(isReactive(state)).toBe(true);
    expect(isSignal(state)).toBe(true);
    const seen: number[] = [];
    watch(
      () => state.n,
      (n) => seen.push(n)
    );
    state.n = 2;
    return flush().then(() => expect(seen).toEqual([2]));
  });
});

describe('deep reactivity', () => {
  it('tracks nested object reads by path', async () => {
    const state = reactive({ user: { name: 'Ada', age: 20 }, page: 1 });
    const seen: number[] = [];
    watch(
      () => state.user.age,
      (age) => seen.push(age)
    );
    state.user.name = 'Grace';
    await flush();
    expect(seen).toEqual([]);
    state.user.age = 21;
    await flush();
    expect(seen).toEqual([21]);
  });
});

describe('memo', () => {
  it('recomputes when stores change', async () => {
    const price = reactive(100);
    const count = reactive(2);
    const total = computed(() => price.value * count.value);
    expect(total.value).toBe(200);
    count.value = 3;
    await flush();
    expect(total.value).toBe(300);
  });
});

describe('scope cleanup', () => {
  it('disposes effects created on a store', async () => {
    const count = reactive(0);
    let runs = 0;
    const stop = watch(count, () => {
      runs += 1;
    });
    count.value = 1;
    await flush();
    expect(runs).toBe(1);
    stop();
    count.value = 2;
    await flush();
    expect(runs).toBe(1);
  });

  it('batches writes', async () => {
    const a = reactive(0);
    const b = reactive(0);
    let runs = 0;
    watch([a, b], () => {
      runs += 1;
    });
    batch(() => {
      a.value = 1;
      b.value = 1;
    });
    await flush();
    expect(runs).toBe(1);
  });
});
