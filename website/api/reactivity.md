# 响应式 API

响应式核心位于 `@lania-v/runtime/reactivity` 二级入口：

```ts
import { signal, computed, effect, watch } from '@lania-v/runtime/reactivity';
```

`@lania-v/runtime` 会整体再导出它，所以 `from '@lania-v/runtime'` 同样可用；框架内部（组件宿主、slot updater、SSR）也统一从这里取用。
`lania-v` 的响应式系统只有四个核心概念：

- **Signal**：可读可写的最小状态单元；
- **Memo**：由其他响应式值派生的只读值；
- **Effect**：依赖变化后执行的副作用；
- **Scheduler**：决定这些任务何时执行、以什么顺序执行。

理解这四者的关系，比记住函数签名更重要：

```text
Signal 写入（.value =）
  → 通知订阅它的 job
  → Scheduler 排队
  → Memo / Effect / Updater 执行
```

## Signal

### `signal()`

```ts
signal<T>(initialValue: T, scheduler?: Scheduler): Signal<T>
```

创建一个 Signal。第二个参数允许你把该 Signal 的更新交给自定义调度器；绝大多数场景使用默认值即可。

```ts
import { signal } from '@lania-v/runtime';

const count = signal(0);
```

#### 为什么用 `.value` 读取

Signal 返回的是一个只读盒子对象，读取路径是 `.value`：

```ts
count.value; // 0
```

这样做有两个直接好处：

1. 读取动作可以被依赖收集系统感知（getter 每次访问都会收集依赖）；
2. 全框架统一读写口：signal 用 `sig.value`，reactive 对象用裸字段，写入都是纯赋值。

```ts
function useDouble(source: ReadonlySignal<number>) {
  return computed(() => source.value * 2);
}

const double = useDouble(count);
```

只要访问 `.value`，依赖关系就成立。

#### 读取语义

| 写法                         | 是否收集依赖 | 说明                                |
| ---------------------------- | ------------ | ----------------------------------- |
| `count.value`                | 是           | 在 Effect / Memo / Updater 中被记录 |
| `untrack(() => count.value)` | 否           | 非追踪读取，适合“看一眼但不订阅”    |

`untrack()` 的典型场景是在追踪上下文里读取初始值：

```ts
const initial = untrack(() => count.value);
```

#### 写入语义

```ts
count.value = 1;
```

写入通过 `.value =` 赋值完成。它遵循以下规则：

1. 用 `Object.is()` 比较新旧值；
2. 值相等时直接返回当前值，不通知任何订阅者；
3. 值不等时先更新内部值，再把所有订阅 job 交给调度器。

```ts
count.value = Number.NaN;
count.value = Number.NaN; // 相等，不会触发更新
```

写入语义是纯赋值：赋函数值就是存储函数本身，不会当作 updater 调用。

#### 调度器参数

```ts
const custom = signal(0, myScheduler);
```

`Signal` 的 `.value` 写入本身不执行订阅者，而是调用：

```ts
scheduler.scheduleSignal(updater, getSignalPriority());
```

因此：

- 同一个 Signal 的多个订阅者会被合并调度；
- 优先级由当前 `getSignalPriority()` 决定；

### `Signal<T>`

```ts
type Signal<T> = {
  value: T; // 读建立依赖，写触发通知
};
```

| 成员          | 说明                           |
| ------------- | ------------------------------ |
| `.value` 读   | 读取并收集依赖                 |
| `.value =` 写 | 写入新值（纯赋值，非 updater） |

订阅集合与调试编号放在 Symbol 内部槽里，不进入公共类型；运行时集成层通过 `@lania-v/runtime/internal` 访问。

### `ReadonlySignal<T>`

```ts
type ReadonlySignal<T> = {
  readonly value: T;
};
```

`computed()`、`readonly()` 都返回这种形态。

### `readonly()`

```ts
readonly<T>(signal: SignalSource<T>): ReadonlySignal<T>
```

创建一个只读视图。它**不复制**内部值，也不复制订阅集合：

```ts
const count = signal(0);
const publicCount = readonly(count);

publicCount.value; // 0
// publicCount.value = 1; // 类型错误（只读）
```

视图和原 Signal 是同一个对象（仅类型收窄为只读），因此：

- 通过原 Signal 写入，视图会收到通知；
- 无法通过视图写入。

适合把内部状态暴露给外部读取，但保留写入控制权。

## Memo

### `computed()`

```ts
computed<T>(compute: () => T, scheduler?: Scheduler): ReadonlySignal<T>
```

创建一个派生 Signal：

```ts
const first = signal('Ada');
const last = signal('Lovelace');

const fullName = computed(() => `${first.value} ${last.value}`);
fullName.value; // 'Ada Lovelace'
```

#### 创建时是惰性的

`computed()` 是懒求值：创建时不计算，首次读取 `.value` 时才求值并收集依赖（首次计算在 `untrack()` 语义下进行，不会把外层依赖误加进来）：

```ts
const fullName = computed(() => `${first.value} ${last.value}`);
// 此刻还没有执行计算
fullName.value; // 'Ada Lovelace'，首次读取时才计算
```

此后依赖变化时，只会把 computed 标记为脏并通知下游订阅者；重新计算推迟到下一次读取时（命中缓存：依赖未变直接返回上次结果）。

#### 什么时候用 Memo

适合：

- 昂贵的过滤 / 排序 / 格式化；
- 一个派生值被多个位置读取；
- 需要把“依赖关系”显式固定下来。

不适合：

- 纯副作用（用 `effect()`）；
- 只读一次的普通值（直接读 Signal）；
- 结果依赖非响应式外部变量，但你又期望自动更新。

#### 编译组件中的差异

在 `.lania.tsx` 中，编译器会把 `computed()` 声明编译成实例上的 `createComputedAccessor`：

```ts
// 源码
const double = computed(() => count.value * 2);

// 编译后（概念上）
double = createComputedAccessor(() => this.count.value * 2);
```

差异：

| `computed`            | `createComputedAccessor`                 |
| --------------------- | ---------------------------------------- |
| 缓存结果              | 每次读取重新计算                         |
| 有内部 Signal         | 没有内部 Signal                          |
| 依赖变化时重算        | 不参与调度                               |
| 返回 `ReadonlySignal` | 返回 `ComputedAccessor`（`.value` 读取） |

模板中的依赖由编译器静态注入，因此不需要句柄自己缓存。

### `createComputedAccessor()`

```ts
createComputedAccessor<T>(compute: () => T): ComputedAccessor<T>

type ComputedAccessor<T> = { readonly value: T };
```

用法：

```ts
const accessor = createComputedAccessor(() => count.value * 2);
accessor.value; // 每次读取重新计算
```

它适合“每次都希望拿到最新值、但不需要缓存”的场景。业务代码通常不需要直接使用它。

## Effect

### `effect()`

```ts
effect(effect: EffectCallback, scheduler?: Scheduler): WatchStopHandle

type EffectCallback = () => void | (() => void);
type WatchStopHandle = () => void;
```

```ts
const stop = effect(() => {
  console.log('count =', count.value);
});
```

执行语义：

1. 创建时立即执行一次；
2. 依赖变化时，通过 `scheduler.scheduleEffect()` 排队；
3. 下一次执行前调用上一次返回的清理函数；
4. 调用 `stop()` 时执行清理并解绑依赖。

```ts
const stop = effect(() => {
  const id = setInterval(() => console.log(count.value), 1000);
  return () => clearInterval(id);
});

stop();
```

#### 执行时机

Effect 不在 `.value` 写入的同步调用栈里执行。调度器会把它放到当前轮 signal / lifecycle 更新之后：

```text
Signal 更新
  → 生命周期
  → Effect
```

因此 Effect 通常看到的是“本轮稳定后的状态”。

#### 自动清理

`effect()` 会调用 `onOwnerCleanup(stop)`。如果当前存在 Owner（例如 `createScope()`），Effect 会随作用域销毁自动停止。

```ts
const scope = createScope(() => {
  effect(() => console.log(count.value));
});

scope.dispose(); // effect 自动停止
```

#### 编译组件中的差异

在 `.lania.tsx` 中，编译器会把直接出现的 `effect(...)` 识别为组件 effect，并生成 `EffectUpdater`：

- 组件连接时 attach；
- 组件断开时 detach；
- 不需要手写 `stop()`。

### `watch()`

```ts
interface WatchOptions {
  immediate?: boolean;
}

watch<T, Immediate extends boolean = false>(
  source: WatchSource<T>,
  callback: (
    current: T,
    previous: Immediate extends true ? T | undefined : T
  ) => void,
  options?: WatchOptions & { immediate?: Immediate },
  scheduler?: Scheduler
): WatchStopHandle

watch<T extends readonly unknown[], Immediate extends boolean = false>(
  sources: { [K in keyof T]: WatchSource<T[K]> },
  callback: (
    current: T,
    previous: Immediate extends true ? T | undefined : T
  ) => void,
  options?: WatchOptions & { immediate?: Immediate },
  scheduler?: Scheduler
): WatchStopHandle
```

`WatchSource<T>` 可以是 signal，也可以是返回值的 getter：

```ts
const stop = watch(count, (current, previous) => {
  console.log(`${previous} -> ${current}`);
});

// getter：自动追踪内部读到的 signal 与 reactive 路径
watch(
  () => form.status,
  (current, previous) => {
    console.log(previous, '->', current);
  }
);
```

第三参是选项，第四参才是调度器：

```ts
watch(
  count,
  (current, previous) => {
    console.log(current, previous);
  },
  { immediate: true }
);

watch(
  () => ({ status: form.status, account: form.account }),
  (current, previous) => {
    console.log(current, previous);
  }
);
```

选项行为：

| 选项        | 行为                                                   |
| ----------- | ------------------------------------------------------ |
| `immediate` | 创建时同步执行一次回调，首次 `previous` 为 `undefined` |

getter 源默认按值比较（`Object.is` + 对普通对象/数组的结构化递归比较），所以 `form.status` 写入相同内容不会触发回调；DOM 节点、类实例按引用比较。

与 `effect()` 的区别：

| `effect`       | `watch`                                        |
| -------------- | ---------------------------------------------- |
| 创建时立即执行 | 默认不立即执行（`immediate: true` 时立即执行） |
| 回调无参数     | 回调收到新旧值                                 |
| 适合副作用     | 适合观察变化                                   |
| 可返回清理函数 | 不处理清理函数                                 |

多个来源：

```ts
watch([first, last], ([nextFirst, nextLast], [prevFirst, prevLast]) => {
  console.log('name changed');
});
```

::: warning 在编译组件中使用 watch
编译器只接管直接出现的 `effect()`。`watch()` 返回的停止函数需要自己保存，并在 `onCleanup()` 中调用，或把 `watch()` 放进 `createScope()`。
:::

### `untrack()`

```ts
untrack<T>(run: () => T): T
```

在不收集依赖的上下文中执行：

```ts
effect(() => {
  const current = count.value;
  const snapshot = untrack(() => other.value);
  console.log(current, snapshot);
});
```

- `current` 会订阅；
- `snapshot` 不会订阅。

## Scheduler

### 设计目标

`Scheduler` 负责：

- 把更新合并到微任务；
- 按优先级分桶；
- 区分普通更新、生命周期、effect；
- 提供 transition 分片；
- 提供 `tick()` 等待稳定。

```ts
import { defaultScheduler, Scheduler } from '@lania-v/runtime';
```

`defaultScheduler` 是模块级单例。Signal、Effect、`tick()`、`batch()` 默认都用它。

### 优先级

```ts
type SchedulerPriority = 'high' | 'normal' | 'low';
```

| 优先级   | 典型用途           |
| -------- | ------------------ |
| `high`   | 条件更新（`When`） |
| `normal` | 普通 Signal 更新   |
| `low`    | effect             |

执行顺序：

```text
high → normal → low
  → lifecycle
  → effect
```

### 方法

```ts
class Scheduler {
  schedule(job: Job, priority?: SchedulerPriority): void;
  scheduleSignal(job: Job, priority?: SchedulerPriority): void;
  scheduleLifecycle(job: Job): void;
  scheduleEffect(job: Job): void;

  flush(): void;
  batch<T>(fn: () => T): T;
  tick(): Promise<void>;

  get size(): number;
}
```

### 模块级快捷函数

```ts
import {
  schedule,
  scheduleSignal,
  scheduleLifecycle,
  scheduleEffect,
  scheduleIdle,
  batch,
  tick,
  createDoubleBufferState,
} from '@lania-v/runtime';
```

它们都转发到 `defaultScheduler`。

### `batch()`

```ts
const a = signal(0);
const b = signal(0);
const total = computed(() => a.value + b.value);

batch(() => {
  a.value = 1;
  b.value = 2;
});

total.value; // 3，只计算一次
```

`batch()` 通过 `batchDepth` 阻止调度。出栈后统一安排一轮 flush。

### `tick()`

```ts
await tick();
```

等待当前调度器稳定：

- 不在 flush；
- 没有待执行任务。

如果调用时已经空闲，会延迟一个微任务再检查，使同一调用栈后续的 `schedule()` 能并入本次等待。

::: tip tick 的边界
`tick()` 不等待 `setTimeout`、动画、网络请求或 transition 的 unit-of-work。
:::

## Reactive 对象状态

`reactive()` 是响应式 API 的一员，提供按路径精确订阅的深层对象状态。它位于 `@lania-v/runtime/internal`：

```ts
import { reactive, toRaw } from '@lania-v/runtime/internal';
```

### `reactive()`

对象形态返回 Vue 风格的裸 Proxy，直接读写字段：

```ts
const state = reactive({ user: { name: 'Ada', tags: ['a'] }, page: 1 });

state.user.name; // 读
state.user.name = 'Grace'; // 写
state.user.tags[0] = 'b'; // 数组元素
state.page += 1; // 自增
toRaw(state); // 取原始对象（无订阅、无 Proxy 包装）
```

原始值初始值时退化为 ref 式句柄，通过 `.value` 读写：

```ts
const count = reactive(0);
count.value; // 读
count.value = 5; // 写
```

字段命名没有任何保留字——`peek` / `reset` / `hydrate` 等都可以作为普通数据字段：

```ts
const state = reactive({ peek: 1, reset: 2 });
state.peek = 3;
```

#### 不可变更新

写入沿路径做**不可变更新**：只有路径上的对象被替换，兄弟字段保持原引用。

```ts
const before = toRaw(state);
state.user.name = 'Grace';
before.user.name; // 'Ada'（旧快照不受影响）
```

#### 路径级精确订阅

`state.user.name` 只登记 `['user', 'name']` 这一条路径的订阅。兄弟字段变化不会唤醒只关心该路径的 updater：

```ts
watch(
  () => state.user.age,
  (age) => console.log(age)
);

state.user.name = 'Grace'; // 不触发
state.user.age = 21; // 触发
```

读取路径遵循“精确订阅”：

- 读叶子值（`state.user.name`）订阅 `['user', 'name']`，兄弟字段变化不会唤醒；
- 读对象本身（`state.user`）**不**订阅该路径，只有枚举（`Object.keys` / `JSON.stringify`）或读它的属性时才建立订阅；
- 整体替换 `user`（`state.user = { ... }`）时，其下所有已订阅路径都会被唤醒。

`pathVersionSignal(state, ['user', 'name'])`（`internal` 入口）返回该路径对应的版本号 signal——编译器生成的依赖就是它，也供需要运行时手写路径订阅的场景使用。

#### 编译器中的依赖注入

编译器会静态识别对象状态句柄：模板 / computed / effect 里读到的路径会被记录，并通过 `pathVersionSignal(state, [...])` 生成的依赖直接挂到 updater 的 `deps` 上——不依赖运行时自动追踪。因此 `state.user.name` 这样的读取在编译期就决定了订阅粒度。

#### `watch` 监听

对象状态本身是 signal-like，可直接作为 `watch` 源：

```ts
watch(state, (current, previous) => {
  console.log(previous, '->', current);
});

// 只监听某个路径
watch(
  () => state.user.name,
  (name) => console.log('name:', name)
);
```

#### 隔离

每个 `reactive()` 是独立实例，SSR / 测试直接传引用即可。需要“回到初始值”时自己保存初始对象并整体替换：`Object.assign(state, initial)`。

> 早期版本的 `@lania-v/store` 包与 `createStore()` 已删除，对象状态并入 `reactive()`。

## `.lania.*` 的 signal 裸读写

在 `.lania.tsx` 与 `.lania.ts` 文件中，signal 可以省略 `.value` 直接读写：

```tsx
import { signal, computed, watch } from '@lania-v/runtime/reactivity-lania';

export default defineComponent(function Counter() {
  let count = signal(0);
  const doubled = computed(() => count * 2);
  watch(count, (current, previous) => console.log(previous, current));

  return (
    <button onClick={() => (count = count + 1)}>
      {count} / {doubled}
    </button>
  );
});
```

编译器在编译期完成改写：

| 源码写法                                                             | 编译结果                                                       |
| -------------------------------------------------------------------- | -------------------------------------------------------------- |
| 读 `count` / `count.value`                                           | `this.count.value`（两种写法等价）                             |
| 写 `count = x` / `count += n` / `count++` / `count.value = x`        | `this.count.value = ...`                                       |
| `watch(count, cb)` / `watch([count, other], cb)`                     | `watch(() => this.count.value, cb)`（裸 source 包装成 getter） |
| `readonly(count)` / `isSignal(count)` / `provideContext(ctx, count)` | 保留 Signal 对象本身                                           |
| `reactive(...)` 句柄                                                 | 不参与裸信号改写，保持 Vue 风格裸字段读写                      |

要点：

- **可写信号用 `let` 声明**：`count = x` 需要可重新赋值，`const` 在 TS 层面会报“不能赋值给常量”；
- **类型入口**：`.lania.*` 里从 `@lania-v/runtime/reactivity-lania` 导入，`signal` / `computed` 的类型是裸值 `T`，`watch` 接受裸 source；非 `.lania.*` 文件继续用 `@lania-v/runtime/reactivity` 的 `Signal<T>`；
- **`.lania.ts`**：没有组件实例，裸读写直接改写成模块变量的 `.value` 访问（函数参数等同名局部变量不会被误改）；
- 显式 `.value` 写法完全兼容，不会出现 `count.value.value` 的二次包裹。

::: tip 类型入口配置
在项目的 `tsconfig.json` 中为 `@lania-v/runtime/reactivity-lania` 添加指向该入口的 `paths` 映射
（playground 已内置该映射），否则 tsc 会按普通 reactivity 类型检查而报错。
:::

## Owner / Scope

### 为什么需要 Owner

组件内的 Effect / Memo / Resource 由组件托管。组件外创建的资源需要一个显式归属，否则无法统一释放。

```ts
interface Owner {
  parent: Owner | null;
  disposers: Set<() => void>;
  disposed: boolean;
}

interface Scope<T> {
  value: T;
  dispose: () => void;
}
```

### `createScope()`

```ts
const scope = createScope(() => {
  const count = signal(0);

  effect(() => {
    console.log(count.value);
  });

  return count;
});

scope.value.value = 1;
scope.dispose();
```

作用域内这些 API 会自动注册清理：

- `effect()`
- `computed()`
- `watch()`（需要手动调用停止函数）

### `getOwner()` / `runWithOwner()`

```ts
const owner = getOwner();

runWithOwner(owner, () => {
  effect(() => {
    /* 归属到指定 owner */
  });
});
```

### `onOwnerCleanup()`

```ts
onOwnerCleanup(cleanup: () => void): () => void
```

把清理函数挂到当前 Owner：

- 没有 Owner 时原样返回；
- Owner 已销毁时立即执行；
- 返回一个函数用于手动移除。

## Context

实践用法、Provider 查找规则与常见问题见 [上下文（Context）](/guide/context)。

### 设计模型

Context 通过 DOM 事件冒泡实现，不依赖组件树全局变量：

```text
consumer dispatch 'lania:context-request'
  → 最近的 provider 拦截
  → resolve 对应 ReadonlySignal
```

优点：

- Custom Element 与函数组件共用；
- 跨 Shadow DOM 使用 `composed: true`；
- 没有 Provider 时自动退回默认值。

### `createContext()`

```ts
createContext<T>(defaultValue: T, description?: string): Context<T>

interface Context<T> {
  readonly id: symbol;
  readonly defaultValue: ReadonlySignal<T>;
  readonly description?: string;
}
```

```ts
const ThemeContext = createContext<'light' | 'dark'>('light');
```

### `provideContext()`

```ts
// 运行时：显式指定宿主
provideContext<T>(
  host: EventTarget,
  context: Context<T>,
  value: T | ReadonlySignal<T> | (() => T)
): () => void

// 编译组件内：编译器补 this
provideContext<T>(
  context: Context<T>,
  value: T | ReadonlySignal<T> | (() => T)
): () => void
```

```ts
// 运行时 / 自定义元素
const dispose = provideContext(element, ThemeContext, themeSignal);
dispose();

// 编译组件内（会被改写成 provideContext(this, ThemeContext, theme)）
provideContext(ThemeContext, theme);
```

行为：

- 在 `host` 上监听 `lania:context-request`；
- 匹配 `context.id` 时 `stopPropagation()`；
- 把值解析为只读 Signal；
- 返回取消提供的函数。

值类型：

| 传入          | 行为                            |
| ------------- | ------------------------------- |
| Signal / Memo | 直接使用                        |
| `() => T`     | 初始化时求值一次，包装为 Signal |
| 普通值        | 包装为 Signal                   |

### `useContext()`

```ts
useContext<T>(
  context: Context<T>,
  host?: { dispatchEvent(event: Event): boolean }
): ReadonlySignal<T>
```

在组件作用域内自动使用当前宿主：

```tsx
const theme = useContext(ThemeContext);
return <p>{theme.value}</p>;
```

在组件外或需要显式指定宿主时传第二个参数：

```ts
const theme = useContext(ThemeContext, element);
theme.value; // 当前值
```

没有 provider 时返回 `context.defaultValue`。

## 工具

### `uniqueId()`

```ts
uniqueId(prefix?: string): string
```

```ts
const id = uniqueId('field'); // 'field-1'
```

- 单调递增；
- 服务端 / 客户端按相同顺序渲染时能得到一致序列；
- 适合 `label for`、`aria-labelledby`；
- 不保证并发请求之间隔离。

### 高级追踪 API

```ts
import {
  isTracking,
  trackSignals,
  linkTrackedSignals,
} from '@lania-v/runtime/advanced';

const { value, deps } = trackSignals(() => count.value + other.value);
```

| API                        | 说明                             |
| -------------------------- | -------------------------------- |
| `isTracking()`             | 当前是否在收集依赖               |
| `trackSignals(run)`        | 执行并返回 `{ value, deps }`     |
| `linkTrackedSignals(deps)` | 把一组 Signal 加入当前收集上下文 |

这些 API 主要供高级集成和运行时内部使用。

## 常见问题

### 为什么 `count.value = 1` 后立刻读 `count.value` 是新值？

Signal 内部值同步更新，调度只影响订阅者。

### 为什么 Effect 里读不到 DOM 更新后的结果？

Effect 在 lifecycle 之后执行；需要等待 DOM 写入完成时使用 `await tick()`。

### 为什么 Memo 没有重新计算？

检查它是否真的读取了目标 Signal，或表达式是否被编译成静态值。

### 为什么对象状态的深层修改没有触发更新？

对象状态的深层修改必须通过可写代理字段直接赋值：`state.user.name = 'x'`（对象状态没有 `.value` / `.set()` 句柄）。另外，直接读对象本身（`state.user`）不建立该路径的订阅，只有读它的叶子属性或枚举才会订阅。
