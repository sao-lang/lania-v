# 状态管理

`lania-v` 把状态分成两层：

- **响应式原语**（`@lania-v/runtime/reactivity`）：`createSignal()` / `createMemo()` / `watch()` / `batch()`，用于组件局部状态与框架内部；
- **对象状态**（`@lania-v/runtime/internal`）：`createReactive()` 提供一份按路径精确订阅的深层对象状态。

局部状态或单一值用 `createSignal()`；需要一组字段的整体状态（表单、列表、配置）并希望按字段精确订阅时，用 `createReactive()`。

## Signal 还是 Reactive

| 场景                         | 选择                                    |
| ---------------------------- | --------------------------------------- |
| 只在单个组件内使用           | `createSignal()`                        |
| 跨组件共享的单一值           | 提升到父组件，通过 props / context      |
| 互相派生的状态               | `createMemo()`                          |
| 一组字段的整体状态（如表单） | `createReactive({...})` + 路径写入      |
| 批量修改多个值               | `batch()`                               |
| 按 key 派生同构状态          | `Map` + `createSignal()`                |
| SSR / 测试需要隔离           | 每个请求各自 `createReactive()`，传引用 |

## 引入

```ts
import { createReactive } from '@lania-v/runtime/internal';
```

`createReactive()` 返回的对象本身就是 signal-like：`watch(state, cb)` 直接可用，编译器会把声明提升为组件实例字段，模板里 `state.value.x` 进入 updater 的依赖集合。

编译器会静态识别对象状态句柄：模板 / computed / effect 里读到的路径会被记录，并通过 `state.pathVersion([...])` 生成的依赖直接挂到 updater 的 `deps` 上——不依赖运行时自动追踪。因此 `state.value.user.name` 这样的读取在编译期就决定了订阅粒度。

> 早期版本的 `@lania-v/store` 包与 `createStore()` 已删除，对象状态并入 `@lania-v/runtime/internal` 的 `createReactive()`。

## `createReactive()`

```ts
const count = createReactive(0);
count.value; // 读
count.value = 5; // 整体写
count.value = (prev) => prev + 1; // 函数式写
count.peek(); // 不建立订阅的读取
count.reset(); // 回到初始值
```

### 路径写入

对象型状态支持点路径、数组路径与分段参数三种写法：

```ts
const state = createReactive({ user: { name: 'Ada', tags: ['a'] } });

state.set('user.name', 'Grace'); // 点路径
state.set(['user', 'tags', 0], 'b'); // 数组路径
state.set('user', 'name', 'Lin'); // 分段路径
state.set('user', 'name', (name) => name.toUpperCase()); // updater
```

写入沿路径做**不可变更新**：只有路径上的对象被替换，兄弟字段保持原引用。

```ts
const before = state.peek();
state.set('user.name', 'Grace');
before.user.name; // 'Ada'（旧快照不受影响）
```

### 深度响应

`state.value.user.name` 只登记 `['user', 'name']` 这一条路径的订阅。兄弟字段变化不会唤醒只关心该路径的 updater：

```ts
const state = createReactive({ user: { name: 'Ada', age: 20 }, page: 1 });

watch(
  () => state.value.user.age,
  (age) => console.log(age)
);

state.set('user.name', 'Grace'); // 不触发
state.set('user.age', 21); // 触发
```

路径视图是只读的。直接写 `state.value.user.name = 'x'` 会抛错，必须走 `set()` 或整体赋值 `.value =`。

读取路径也遵循“精确订阅”：

- 读叶子值（`state.value.user.name`）订阅 `['user', 'name']`，兄弟字段变化不会唤醒；
- 读对象本身（`state.value.user`）**不**订阅该路径，只有枚举（`Object.keys` / `JSON.stringify`）或读它的属性时才建立订阅；
- 写入 `state.set('user', ...)` 整体替换 `user` 时，其下所有已订阅路径都会被唤醒。

`state.pathVersion(['user', 'name'])` 返回该路径对应的版本号 signal——编译器生成的依赖就是它，也供需要在运行时手写路径订阅的场景使用。

### `watch` 监听

对象状态本身是 signal-like，可直接作为 `watch` 源：

```ts
watch(state, (current, previous) => {
  console.log(previous, '->', current);
});

// 只监听某个路径
watch(
  () => state.value.user.name,
  (name) => console.log('name:', name)
);
```

## 派生与动作

框架不提供 atom 抽象。派生用 `createMemo()`，批量写入用 `batch()`：

```ts
import { createMemo, batch } from '@lania-v/runtime/reactivity';

const total = createMemo(() => price.value * count.value);

const addTodo = (text: string) =>
  batch(() => {
    todos.value = [...todos.value, { text }];
    draft.value = '';
  });
```

按 key 派生同构状态用一张 `Map`：

```ts
const cache = new Map<string, ReturnType<typeof createReactive>>();
const reactiveOf = (id: string) => {
  if (!cache.has(id)) cache.set(id, createReactive({ id }));
  return cache.get(id)!;
};
```

## 快照与恢复

每个 `createReactive()` 是独立实例，SSR / 测试直接传引用即可：

```ts
const state = createReactive({ a: 1 });
const snapshot = state.snapshot();
state.set('a', 2);
state.hydrate(snapshot); // 恢复
state.dispose(); // 清空订阅与路径版本
```

## 组合示例

```tsx
import { createReactive } from '@lania-v/runtime/internal';
import { createMemo, batch, watch } from '@lania-v/runtime/reactivity';
import { defineComponent } from '@lania-v/runtime';
import { Each, When } from '@lania-v/runtime/advanced';

type Todo = { id: string; text: string; done: boolean };

const state = createReactive<{ todos: Todo[]; draft: string }>({
  todos: [],
  draft: '',
});

const remaining = createMemo(
  () => state.value.todos.filter((t) => !t.done).length
);

const addTodo = () => {
  const text = state.value.draft.trim();
  if (!text) return;
  batch(() => {
    state.set('todos', (todos) => [
      ...todos,
      { id: crypto.randomUUID(), text, done: false },
    ]);
    state.set('draft', '');
  });
};

const toggle = (id: string) =>
  state.set('todos', (todos) =>
    todos.map((t) => (t.id === id ? { ...t, done: !t.done } : t))
  );

export default defineComponent(function TodoApp() {
  return (
    <section>
      <input
        model={{
          source: {
            get: () => state.value.draft,
            set: (value) => state.set('draft', String(value ?? '')),
          },
        }}
        onKeyDown={{ handler: addTodo, modifiers: { enter: true } }}
      />
      <p>剩余 {remaining.value} 项</p>
      <Each items={state.value.todos} key={(todo) => todo.id}>
        {(todo) => (
          <label>
            <input
              type="checkbox"
              model={{
                prop: 'checked',
                source: { get: () => todo.done, set: () => toggle(todo.id) },
              }}
            />
            <span>{todo.text}</span>
          </label>
        )}
      </Each>
      <When when={state.value.todos.length === 0}>
        <p>暂无待办</p>
      </When>
    </section>
  );
});
```

## 下一步

- [响应式 API](/api/reactivity)：Signal / Memo / Effect / Watch 的完整签名。
- [包与导出入口](/api/packages)：`@lania-v/runtime` 与 `@lania-v/runtime/advanced` 的分工。
- [增强组件 API](/api/enhanced-components)：`When` / `Each` / `KeepAlive` 等组件的入口位置。
