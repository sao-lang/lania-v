import { beforeEach, describe, expect, it } from 'vitest';

import { createReactive, isReactive } from '@lania-v/runtime/internal';
import {
  batch,
  createMemo,
  isSignal,
  watch,
} from '@lania-v/runtime/reactivity';

const flush = async (times = 3): Promise<void> => {
  for (let index = 0; index < times; index += 1) {
    await Promise.resolve();
  }
};

beforeEach(() => {});

describe('createReactive', () => {
  it('reads and writes values', () => {
    const count = createReactive(0);
    expect(count.value).toBe(0);
    count.value = 5;
    count.value = count.value + 1;
    expect(count.value).toBe(6);
  });

  it('supports dot paths, array paths and segmented paths', () => {
    const state = createReactive({ user: { name: 'Ada', tags: ['a'] } });
    state.set('user.name', 'Grace');
    expect(state.value.user.name).toBe('Grace');
    state.set(['user', 'tags', 0], 'b');
    expect(state.value.user.tags[0]).toBe('b');
    state.set('user', 'name', 'Lin');
    expect(state.value.user.name).toBe('Lin');
  });

  it('updates immutably along the changed path', () => {
    const state = createReactive({ user: { name: 'Ada', age: 20 }, page: 1 });
    const before = state.peek();
    state.set('user.name', 'Grace');
    expect(state.peek()).not.toBe(before);
    expect(state.peek().page).toBe(1);
  });

  it('resets to the initial value', () => {
    const count = createReactive(0);
    count.value = 9;
    count.reset();
    expect(count.value).toBe(0);
  });

  it('is signal-like for watch / memo / isSignal', () => {
    const state = createReactive({ n: 1 });
    expect(isReactive(state)).toBe(true);
    expect(isSignal(state)).toBe(true);
    const seen: number[] = [];
    watch(
      () => state.value.n,
      (n) => seen.push(n)
    );
    state.set('n', 2);
    return flush().then(() => expect(seen).toEqual([2]));
  });
});

describe('deep reactivity', () => {
  it('tracks nested object reads by path', async () => {
    const state = createReactive({ user: { name: 'Ada', age: 20 }, page: 1 });
    const seen: number[] = [];
    watch(
      () => state.value.user.age,
      (age) => seen.push(age)
    );
    state.set('user.name', 'Grace');
    await flush();
    expect(seen).toEqual([]);
    state.set('user.age', 21);
    await flush();
    expect(seen).toEqual([21]);
  });
});

describe('memo', () => {
  it('recomputes when stores change', async () => {
    const price = createReactive(100);
    const count = createReactive(2);
    const total = createMemo(() => price.value * count.value);
    expect(total.value).toBe(200);
    count.value = 3;
    await flush();
    expect(total.value).toBe(300);
  });
});

describe('snapshot', () => {
  it('exports and hydrates a whole store', () => {
    const state = createReactive({ a: 1, b: { c: 2 } });
    state.set('a', 9);
    const snapshot = state.snapshot();
    expect(snapshot.a).toBe(9);
    state.set('a', 0);
    expect(state.value.a).toBe(0);
    state.hydrate(snapshot);
    expect(state.value.a).toBe(9);
  });
});

describe('scope cleanup', () => {
  it('disposes effects created on a store', async () => {
    const count = createReactive(0);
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
    const a = createReactive(0);
    const b = createReactive(0);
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
