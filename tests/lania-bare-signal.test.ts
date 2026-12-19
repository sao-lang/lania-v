import { describe, expect, it } from 'vitest';

import { compileFunctionComponentTsxToModule } from '@lania-v/compiler-tsx';
import { rewriteModuleSignals } from '@lania-v/compiler-tsx';

/**
 * `.lania.*` 中 signal 的裸读写能力：
 * - 读 `count` / `count()` / `count.value` 等价；
 * - 写 `count = x` / `count += n` / `count.value = x` 等价；
 * - `watch(count, cb)` 与 `watch([count], cb)` 被编译成 getter 源；
 * - `readonly(count)` / `isSignal(count)` / `provideContext(ctx, count)` 保持 Signal 对象。
 */
describe('lania bare signal access', () => {
  const compile = (source: string): string =>
    compileFunctionComponentTsxToModule('Bare.lania.tsx', source.trim());

  it('rewrites bare reads and writes in lania.tsx', () => {
    const moduleCode = compile(`
import { defineComponent } from '@lania-v/runtime';
import { createSignal, createMemo, watch, readonly, isSignal } from '@lania-v/runtime/reactivity';

export default defineComponent(function BareHost() {
  let count = createSignal(0);
  const doubled = createMemo(() => count * 2);
  const inc = () => { count = count + 1; };
  const add = () => { count += 2; };
  const ro = readonly(count);
  const flag = isSignal(count);
  watch(count, (c: number) => console.log(c));
  return <button onClick={inc}>{count} / {doubled} / {ro.value} / {String(flag)}</button>;
});
`);

    // 裸读走 `.value`；显式 `.value` 保持不二次包裹。
    expect(moduleCode).toContain('this.count.value');
    expect(moduleCode).not.toContain('this.count.value.value');
    // 裸赋值改写成对 `.value` 的赋值。
    expect(moduleCode).toContain('this.count.value = this.count.value + 1');
    expect(moduleCode).toContain('this.count.value += 2');
    // watch 的裸 source 包装成 getter，订阅语义不变。
    expect(moduleCode).toContain('watch(() => this.count.value');
    // 需要 Signal 对象的实参保持对象本身。
    expect(moduleCode).toContain('readonly(this.count)');
    expect(moduleCode).toContain('isSignal(this.count)');
  });

  it('supports count() / count.value / setCount compatibility forms', () => {
    const moduleCode = compile(`
import { defineComponent } from '@lania-v/runtime';
import { createSignal } from '@lania-v/runtime/reactivity';

export default defineComponent(function CompatHost() {
  const count = createSignal(0);
  const setCount = (value: number) => { count.value = value; };
  return <button onClick={() => setCount(count())}>{count.value}</button>;
});
`);

    expect(moduleCode).toContain('this.count.value');
    expect(moduleCode).not.toContain('this.count.value.value');
  });

  it('wraps array watch sources into getters', () => {
    const moduleCode = compile(`
import { defineComponent } from '@lania-v/runtime';
import { createSignal, watch } from '@lania-v/runtime/reactivity';

export default defineComponent(function ArrayWatchHost() {
  const count = createSignal(0);
  const other = createSignal(1);
  watch([count, other], (values: number[]) => console.log(values));
  return <span>{count}</span>;
});
`);

    expect(moduleCode).toContain(
      'watch([() => this.count.value, () => this.other.value]'
    );
  });

  it('keeps createReactive path state on .value semantics', () => {
    const moduleCode = compile(`
import { defineComponent } from '@lania-v/runtime';
import { createReactive } from '@lania-v/runtime/internal';

export default defineComponent(function ReactiveHost() {
  const user = createReactive({ name: 'Ada' });
  return <span>{user.value.name}</span>;
});
`);

    expect(moduleCode).toContain('this.user.value.name');
    expect(moduleCode).not.toContain('this.user.name');
  });

  it('rewrites bare signal reads/writes in lania.ts modules', () => {
    const output = rewriteModuleSignals(
      `
import { createSignal, createMemo, watch } from '@lania-v/runtime/reactivity';
const count = createSignal(0);
const doubled = createMemo(() => count * 2);
export const inc = () => { count += 1; };
export const read = () => count;
export const readValue = () => count.value;
watch(count, (c: number) => console.log(c));
`.trim()
    );

    expect(output).toContain('count.value * 2');
    expect(output).toContain('count.value += 1');
    expect(output).toContain('() => count.value');
    // 显式 `.value` 写法保持原样，不二次包裹。
    expect(output).not.toContain('count.value.value');
    // watch 裸 source 包装为 getter。
    expect(output).toContain('watch(() => count.value');
  });

  it('does not touch shadowed locals in lania.ts modules', () => {
    const output = rewriteModuleSignals(
      `
import { createSignal } from '@lania-v/runtime/reactivity';
const count = createSignal(0);
export const local = (count: number) => count + 1;
export const read = () => count;
`.trim()
    );

    // 参数 `count` 遮蔽了模块 signal，不能改写成 `count.value`。
    expect(output).toContain('(count: number) => count + 1');
    expect(output).toContain('() => count.value');
  });
});
