import { describe, expect, it } from 'vitest';

import { tick, watch } from '@lania-v/runtime/reactivity';
import {
  reactive,
  isReactive,
  toRaw,
  snapshot,
} from '@lania-v/runtime/internal';

/**
 * Vue 风格对象状态（2026-12-20 契约）：
 * - `const state = reactive({...}); state.user.name = 'Grace'` 直接裸读写
 * - 路径级订阅：读叶子值只订阅该路径
 * - 旧写法 `state.value.user.name` / `state.set('user.name', ...)` 作为兼容别名保留
 */
describe('reactive() Vue-style object state', () => {
  it('reads and writes nested properties through proxy', () => {
    const state = reactive({ user: { name: 'Ada', age: 20 }, page: 1 });

    expect(state.user.name).toBe('Ada');
    state.user.name = 'Grace';
    expect(state.user.name).toBe('Grace');
    expect(isReactive(state)).toBe(true);
    expect(snapshot(state)).toEqual({
      user: { name: 'Grace', age: 20 },
      page: 1,
    });
  });

  it('keeps legacy .value / .set access working', () => {
    const state = reactive({ user: { name: 'Ada' } });
    expect(state.value.user.name).toBe('Ada');
    state.set('user.name', 'Lin');
    expect(state.value.user.name).toBe('Lin');
  });

  it('notifies only path readers when a sibling field changes', async () => {
    const state = reactive({ user: { name: 'Ada', age: 20 }, page: 1 });
    const seen: number[] = [];

    watch(
      () => state.user.age,
      (age) => seen.push(age as number)
    );

    state.user.name = 'Grace';
    await tick();
    expect(seen).toEqual([]);

    state.user.age = 21;
    await tick();
    expect(seen).toEqual([21]);
  });

  it('updates immutably along the changed path (siblings keep identity)', () => {
    const state = reactive({ user: { name: 'Ada', age: 20 }, page: 1 });
    const before = snapshot(state);
    state.user.name = 'Grace';
    const after = snapshot(state);
    expect(after).not.toBe(before);
    expect(after.page).toBe(before.page);
    expect(before.user.name).toBe('Ada');
  });

  it('returns the raw object through toRaw', () => {
    const initial = { user: { name: 'Ada' } };
    const state = reactive(initial);
    expect(toRaw(state)).toBe(initial);
  });

  it('supports array element writes', () => {
    const state = reactive({ list: ['a', 'b'] });
    state.list[1] = 'c';
    expect(snapshot(state).list).toEqual(['a', 'c']);
  });
});
