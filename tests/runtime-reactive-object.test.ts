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

  it('patches multiple fields via Object.assign in one call', () => {
    const state = reactive({
      mode: 'login',
      password: '',
      remember: false,
    });

    Object.assign(state, {
      mode: 'register',
      password: 'secret',
      remember: true,
    });

    expect(snapshot(state)).toEqual({
      mode: 'register',
      password: 'secret',
      remember: true,
    });
  });

  it('Object.assign only wakes readers of the written paths', async () => {
    const state = reactive({ mode: 'login', password: '', page: 1 });
    const pages: number[] = [];

    watch(
      () => state.page,
      (value) => pages.push(value as number)
    );

    Object.assign(state, { mode: 'register', password: 'secret' });
    await tick();

    expect(pages).toEqual([]);
    expect(snapshot(state).page).toBe(1);
  });

  it('Object.assign on nested sub-proxy commits the nested path', () => {
    const state = reactive({ user: { name: 'Ada', age: 20 } });

    Object.assign(state.user, { name: 'Grace' });

    expect(snapshot(state).user).toEqual({ name: 'Grace', age: 20 });
  });
});
