import { describe, expect, it } from 'vitest';

import { tick, watch } from '@lania-v/runtime/reactivity';
import * as internal from '@lania-v/runtime/internal';
import { reactive, isReactive, toRaw } from '@lania-v/runtime/internal';

/**
 * reactive Vue 风格改造契约（2026-12-22）：
 * - 对象形态返回裸 Proxy，零保留字；
 * - 辅助能力只留模块函数 toRaw；pathVersion 走 Symbol 槽 + pathVersionSignal；
 * - snapshot/hydrate 从句柄与模块面同时删除。
 */
describe('reactive Vue surface (2026-12-22 contract)', () => {
  it('AC-2: reserved-looking field names are plain data', () => {
    const state = reactive({
      peek: 1,
      reset: 2,
      snapshot: 3,
      hydrate: 4,
      dispose: 5,
      pathVersion: 6,
      proxy: 7,
    });

    expect(state.peek).toBe(1);
    expect(state.reset).toBe(2);
    expect(state.snapshot).toBe(3);
    expect(state.hydrate).toBe(4);
    expect(state.dispose).toBe(5);
    expect(state.pathVersion).toBe(6);
    expect(state.proxy).toBe(7);

    state.peek = 11;
    expect(state.peek).toBe(11);
  });

  it('AC-1/AC-3: bare Proxy recognized by isReactive; toRaw returns raw object', () => {
    const raw = { user: { name: 'Ada' } };
    const state = reactive(raw);

    expect(isReactive(state)).toBe(true);
    expect(toRaw(state)).toBe(raw);
  });

  it('AC-3: snapshot/hydrate module helpers are gone', () => {
    const surface = internal as Record<string, unknown>;
    expect(surface.snapshot).toBeUndefined();
    expect(surface.hydrate).toBeUndefined();
  });

  it('AC-4: pathVersionSignal exposes a subscribable path version', async () => {
    const pathVersionSignal = (internal as Record<string, unknown>)
      .pathVersionSignal as
      | ((state: object, path: readonly string[]) => { value: number })
      | undefined;
    expect(typeof pathVersionSignal).toBe('function');

    const state = reactive({ user: { name: 'Ada' } });
    const version = pathVersionSignal!(state, ['user', 'name']);
    const seen: number[] = [];

    watch(
      () => version.value,
      (value) => seen.push(value as number)
    );

    state.user.name = 'Grace';
    await tick();
    expect(seen).toEqual([1]);
  });

  it('AC-6: primitive reactive keeps ref-style .value', () => {
    const count = reactive(0);
    expect(count.value).toBe(0);
    count.value = 5;
    expect(count.value).toBe(5);
    expect(toRaw(count)).toBe(5);
  });

  it('AC-2: enumeration, spread and Object.defineProperty work on bare Proxy', () => {
    const state = reactive({ a: 1, list: [1, 2] });

    expect(Object.keys(state)).toEqual(['a', 'list']);
    expect({ ...state }).toEqual({ a: 1, list: [1, 2] });
    expect(JSON.stringify(state)).toBe('{"a":1,"list":[1,2]}');

    Object.defineProperty(state, 'extra', {
      value: 9,
      configurable: true,
      enumerable: true,
    });
    expect(state.extra).toBe(9);
    expect(Object.keys(state)).toContain('extra');
  });

  it('AC-2: outer proxy descriptors are configurable (Proxy invariant)', () => {
    const state = reactive({ a: 1, list: [1, 2] });

    expect(Object.getOwnPropertyDescriptor(state, 'a')).toMatchObject({
      configurable: true,
      value: 1,
    });
    expect(Object.getOwnPropertyDescriptor(state.list, 'length')).toMatchObject(
      {
        value: 2,
      }
    );
    expect(Object.isExtensible(state)).toBe(true);
  });

  it('AC-2: array length and indexes enumerate without Proxy invariant errors', () => {
    const state = reactive({ list: [1, 2, 3] });
    expect(Object.getOwnPropertyDescriptor(state.list, 'length')).toMatchObject(
      {
        value: 3,
      }
    );
    state.list.push(4);
    expect(state.list.length).toBe(4);
    expect(JSON.stringify(state)).toBe('{"list":[1,2,3,4]}');
  });
});
