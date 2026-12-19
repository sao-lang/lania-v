# 示例：裸信号读写

这个示例来自 `playground/todo/src/`，覆盖：

- `.lania.tsx` 与 `.lania.ts` 中 signal 省略 `.value` 的裸读写；
- 显式 `.value` 写法的兼容；
- `watch` 裸 source 的订阅；
- `@lania-v/runtime/reactivity-lania` 类型入口。

## 模块级：`.lania.ts`

```ts
// playground/todo/src/bare-signal-store.lania.ts
import { createMemo, createSignal } from '@lania-v/runtime/reactivity-lania';

let count = createSignal(0);

export const doubled = createMemo(() => count * 2);

export const readCount = () => count;

export const increment = () => {
  count = count + 1; // 编译为 count.value = count.value + 1
};

export const decrement = () => {
  count -= 1;
};

export const reset = () => {
  count = 0;
};
```

`.lania.ts` 没有组件实例，裸读写直接改写成模块变量的 `.value` 访问；显式 `count.value`
写法也兼容。

## 组件内：`.lania.tsx`

```tsx
// playground/todo/src/BareSignalDemo.lania.tsx
import { defineComponent } from '@lania-v/runtime';
import {
  createMemo,
  createSignal,
  watch,
} from '@lania-v/runtime/reactivity-lania';

import {
  decrement,
  doubled,
  increment,
  readCount,
  reset,
} from './bare-signal-store.lania.ts';

export default defineComponent(function BareSignalDemo() {
  let local = createSignal(0);
  let name = createSignal('Lania');
  const localDouble = createMemo(() => local * 2);

  watch(local, (current, previous) => {
    console.log(`[bare-signal] local: ${previous} -> ${current}`);
  });

  return (
    <section>
      <p>
        local: {local} / localDouble: {localDouble}
      </p>
      <button onClick={() => (local = local + 1)}>local +1</button>
      <button onClick={increment}>shared +1</button>
      <p>
        shared: {readCount()} / sharedDoubled: {doubled}
      </p>
    </section>
  );
});
```

## 规则

| 写法                                                                 | 编译结果                                                   |
| -------------------------------------------------------------------- | ---------------------------------------------------------- |
| 读 `count` / `count()` / `count.value`                               | `this.count.value`（组件内）/ `count.value`（`.lania.ts`） |
| 写 `count = x` / `count += n` / `count++`                            | `this.count.value = ...`                                   |
| `watch(count, cb)` / `watch([count, other], cb)`                     | `watch(() => this.count.value, ...)`                       |
| `readonly(count)` / `isSignal(count)` / `provideContext(ctx, count)` | 保留 Signal 对象                                           |
| `createReactive(...)` 句柄                                           | 不受影响，保持 `state.value.path` 路径视图语义             |

- **裸赋值需要用 `let` 声明信号**（`const` 在 TS 层面不可重新赋值）。
- 类型入口 `@lania-v/runtime/reactivity-lania` 下 `createSignal` / `createMemo` 返回裸值 `T`；
  需要类型安全的显式 `.value` 时，可从普通 `@lania-v/runtime/reactivity` 入口导入——
  两者运行时是同一实现。
- 在 `tsconfig.json` 中为 `@lania-v/runtime/reactivity-lania` 配置 `paths` 映射（playground 已内置）。
- `.lania.ts` / `.lania.tsx` 由 Vite 插件按 `tsxInclude` 的默认值 `/\.lania\.(ts|tsx)$/`
  拦截，无需额外配置。
