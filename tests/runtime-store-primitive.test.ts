import { describe, expect, it } from 'vitest';

import { createReactive, isReactive } from '@lania-v/runtime/internal';
import {
  batch,
  createMemo,
  isSignal,
  tick,
  watch,
} from '@lania-v/runtime/reactivity';

describe('createReactive (path-subscribing object state)', () => {
  it('reads and writes through value, and is signal-like', () => {
    const count = createReactive(0);
    expect(count.value).toBe(0);
    count.value = 5;
    expect(count.value).toBe(5);
    expect(isReactive(count)).toBe(true);
    expect(isSignal(count)).toBe(true);
  });

  it('supports dot / array / segmented paths and updater functions', () => {
    const state = createReactive({ user: { name: 'Ada', tags: ['a'] } });
    state.set('user.name', 'Grace');
    expect(state.value.user.name).toBe('Grace');
    state.set(['user', 'tags', 0], 'b');
    expect(state.value.user.tags[0]).toBe('b');
    state.set('user', 'name', 'Lin');
    expect(state.value.user.name).toBe('Lin');
    state.set('user.name', (n: string) => n.toUpperCase());
    expect(state.value.user.name).toBe('LIN');
  });

  it('updates immutably along the changed path (siblings keep identity)', () => {
    const state = createReactive({
      user: { name: 'Ada', age: 20 },
      page: 1,
    });
    const before = state.peek();
    state.set('user.name', 'Grace');
    const after = state.peek();
    expect(after).not.toBe(before);
    expect(after.page).toBe(before.page);
    expect(before.user.name).toBe('Ada');
  });

  it('tracks nested reads by path: sibling change does not wake the reader', async () => {
    const state = createReactive({ user: { name: 'Ada', age: 20 }, page: 1 });
    const seen: number[] = [];

    watch(
      () => state.value.user.age,
      (age) => seen.push(age)
    );

    state.set('user.name', 'Grace');
    await tick();
    expect(seen).toEqual([]);

    state.set('user.age', 21);
    await tick();
    expect(seen).toEqual([21]);
  });

  it('reading an object itself does not subscribe; enumerating or reading leaves does', async () => {
    const state = createReactive({ user: { name: 'Ada', age: 20 } });

    let objectReadRuns = 0;
    watch(
      () => state.value.user,
      () => {
        objectReadRuns += 1;
      }
    );
    state.set('user.name', 'Grace');
    await tick();
    // 只比较对象身份的读者不会因内部字段写入被唤醒。
    expect(objectReadRuns).toBe(0);

    let enumeratedRuns = 0;
    watch(
      () => JSON.stringify(state.value.user),
      () => {
        enumeratedRuns += 1;
      }
    );
    state.set('user.name', 'Lin');
    await tick();
    expect(enumeratedRuns).toBe(1);
  });

  it('recomputes memos only for the affected path', async () => {
    const state = createReactive({ a: 1, b: 2 });
    const a = createMemo(() => state.value.a * 10);
    expect(a.value).toBe(10);
    state.set('a', 2);
    await tick();
    expect(a.value).toBe(20);
  });

  it('batches multiple writes into one notification', async () => {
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
    await tick();
    expect(runs).toBe(1);
  });

  it('resets, snapshots and hydrates the whole store', () => {
    const state = createReactive({ a: 1, b: { c: 2 } });
    state.set('a', 9);
    const snapshot = state.snapshot();
    expect(snapshot.a).toBe(9);

    state.set('a', 0);
    state.hydrate(snapshot);
    expect(state.value.a).toBe(9);

    state.reset();
    expect(state.value.a).toBe(1);
  });

  it('disposes its subscriptions', async () => {
    const count = createReactive(0);
    let runs = 0;
    const stop = watch(count, () => {
      runs += 1;
    });
    count.value = 1;
    await tick();
    expect(runs).toBe(1);
    stop();
    count.value = 2;
    await tick();
    expect(runs).toBe(1);
  });
});
