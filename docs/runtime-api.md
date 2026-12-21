# 运行时 API 与 FC / TSX 约定

本文档同时承担两件事：

- 说明 `@lania-v/runtime` 当前已经落地并可直接使用的 API。
- 说明 `FC / TSX` 的正式主路径写法，避免语法规则散落在多份文档中。

> **命名变更（2026-12-20）**：`createSignal` → `signal`，`createMemo` → `computed`，
> `createEffect` → `effect`，`createReactive` → `reactive`。旧名已移除（破坏性变更，
> 随 0.1.0 发布）。对象状态为 Vue 风格裸读写：`const state = reactive({...});
state.user.name = 'Grace';`（对象状态无 `.value` / `.set()` 句柄）。

## 1. 核心响应式 API

### `signal()`

```ts
const count = signal(0);

count.value; // 读
count.value = 1; // 写（纯赋值）
count.value = count.value + 1;
```

### `computed()`

```ts
const count = signal(1);
const doubled = computed(() => count.value * 2);
```

在 `FC / .lania.tsx` 里，`computed` 声明的计算属性会被编译成组件实例上的**可读句柄字段**：

```ts
const account = signal('');
const accountMissing = computed(() => account.value.trim().length === 0);

onMount(() => {
  // 裸引用拿到的是句柄本身，和 signal 一样是对象句柄
  console.log(accountMissing);
  // 取值统一写成调用形式
  console.log(accountMissing.value);
});
```

对应的实例字段形如 `protected accountMissing = createComputedAccessor(() => ...)`：

- `this.accountMissing.value` 读取派生值，`this.accountMissing.peek()` 跳过调用直接取值。
- `this.accountMissing` 不调用时得到的是句柄，而不是布尔值，便于把计算属性当参数传递。
- 句柄不缓存，每次读取都重新求值；模板 updater 的订阅依赖由编译期静态注入，不依赖运行时调度。

### `effect()`

```ts
const count = signal(0);
const stop = effect(() => {
  console.log(count.value);
});

stop();
```

### `readonly()`

```ts
const count = signal(1);
const publicCount = readonly(count);
```

## 2. 函数组件与挂载 API

### `defineComponent()`

```ts
const Counter = defineComponent((props: { title: string }) => {
  return <h1>{props.title}</h1>;
});
```

也支持命名函数形式：

```ts
export default defineComponent(function Counter(props: { title: string }) {
  return <h1>{props.title}</h1>;
});
```

第二个参数可以声明 prop 的 attribute / reflect / 转换规则和事件名单：

```tsx
export default defineComponent(
  function FancyInput(props: FancyInputProps) {
    return <div>{props.count}</div>;
  },
  {
    props: {
      count: { type: Number, reflect: true, default: 0 },
      userName: { type: String, attribute: 'user-name' },
      onSelect: { attribute: false },
    },
    emits: ['select'],
  }
);
```

完整选项见 `prop-options.md`。

选项对象会被**原样**搬进编译产物（`static __laniaOptions`），在类求值时解析。
因此 `props: sharedProps`、`attribute: ATTR_NAMES.count`、
`converter: { from: importedFn }` 这类写法都可以用，不再要求字面量。

### 生命周期 hooks

`FC` 当前正式只保留 3 个 hooks：

- `onMount`
- `onCleanup`
- `onUpdated`

兼容别名仅保留：

- `onMounted` -> `onMount`
- `onUnmounted` -> `onCleanup`

说明：

- 这些 hooks 都是 compile-only marker。
- 它们的正确前提是源码进入 `FC / .lania.tsx` 编译链并被改写。
- 如果直接在公共 runtime 调用，会抛出 compile-only 错误，而不是静默 no-op。

### `createRoot()`

`createRoot()` 是轻量挂载器，只接收“已经可渲染”的值：

```ts
const root = createRoot(container);
root.render(<App />);
root.unmount();
```

说明：

- 适合测试、demo 和直接挂载 JSX 结果。
- 不做 diff，也不会执行函数引用。
- 可以传 `<App />`、`App(props)` 的结果、`Node`、字符串、数组。
- 直接传 `App` 这类函数引用会抛错。

### `lazy()`

```ts
const LazyPanel = lazy(() => import('./LazyPanel'));
await LazyPanel.preload();
```

## 3. Context / Ref / 状态容器

### `createContext()` / `useContext()`

```ts
const ColorSchemeContext = createContext('light');

const Label = defineComponent(() => {
  return useContext(ColorSchemeContext);
});
```

### `provideContext()`

- `provideContext(host, context, value)`：运行时 API，显式指定宿主。
- `provideContext(context, value)`：编译组件内的两参语法糖，会被改写成 `provideContext(this, ...)`；未编译时直接调用会抛错。
- 没有 provider 时，`useContext()` 返回 `context.defaultValue`；在组件外可传第二个参数显式指定宿主。

### `box()`

```ts
const buttonRef = box<HTMLButtonElement>();
// 挂载后直接访问，不需要 .current
buttonRef?.focus();
```

`box()` 是编译期 API：编译产物里会变成普通实例字段
（`buttonRef: HTMLButtonElement | null = null`），`ref={buttonRef}` 会被改写成对该字段赋值。

### `bindProps()` / `bindHandlers()` / `bindSlots()` / `expose()`

这 4 个 API 面向 `FC / TSX` 主路径，提供函数组件内部更清晰的访问面：

- `bindProps()`：得到当前组件的普通属性视图
- `bindHandlers()`：得到父组件传下来的回调型输入视图
- `bindSlots(props?)`：读取默认槽和具名槽；编译后从 `props.children` 读取
- `expose(props, exposed)`：显式定义函数组件暴露给父组件 ref 的公开面

示例：

```tsx
type PanelExpose = {
  focusInput(): void;
  clearInput(): void;
};

type PanelProps = {
  title: string;
  collapsed?: boolean;
  onToggle?: () => void;
  onSubmit?: (id: string) => void;
  ref?: PanelExpose;
};

const Panel = defineComponent((props: PanelProps) => {
  // 无需把 props 传进来：无参调用即可拿到当前组件的属性与回调
  const p = bindProps<PanelProps>();
  const h = bindHandlers<PanelProps>();
  const slots = bindSlots();
  const inputRef = box<HTMLInputElement>();

  expose(props, {
    focusInput: () => {
      inputRef?.focus();
    },
    clearInput: () => {
      if (inputRef) {
        inputRef.value = '';
      }
    },
  });

  return (
    <section>
      <header>{slots.render('header', <h3>{p.title}</h3>)}</header>
      <input ref={inputRef} value={p.title} />
      <main>{slots.renderDefault(<p>empty</p>)}</main>
      <button onClick={() => h.onToggle?.()}>toggle</button>
      <button onClick={() => h.onSubmit?.('42')}>submit</button>
    </section>
  );
});
```

说明：

- `bindProps()` 和 `bindHandlers()` 不替代原始 `props`，只是补一个分流后的访问视图。
- 两个 API 都不接受参数：编译产物会改写成内部工厂
  `createBoundProps(this.props)` / `createBoundHandlers(this.props)`，
  未编译的函数组件由 JSX 运行时提供当前 props；组件上下文之外调用会直接报错。
- `bindHandlers()` 和 `emit()` 不是一回事：前者是父传回调输入，后者是组件对外事件输出。
- `bindSlots()` 覆盖默认槽、具名槽和 fallback；`render()` / `renderDefault()`
  支持额外参数，会透传给函数型 slot（scoped slot 运行时基础）。
- 编译后的组件没有 runtime slot scope，编译器会把 `bindSlots()` 改写成
  `bindSlots(this.props)`，从 `children` prop 读取插槽内容。
- `has(name)` 只判断具名槽本身是否存在，不会被默认槽兜底。
- `expose()` 建立在现有 `ref` / `box()` 之上，不引入新的组件实例系统。
- `expose()` 暴露的是公开面，不等同于组件内部全部状态。

Scoped slot 运行时写法：

```tsx
// 子组件
const slots = bindSlots();
return <div>{slots.renderDefault('empty', item)}</div>;

// 父组件
<Child>{(item: string) => <span>{item}</span>}</Child>;
```

当 slot 内容是函数时，额外参数会按位置透传；`<Slot props={item} />` 使用同一套语义。

## 4. JSX 返回值语义

运行时 JSX 返回的是 `LaniaJsxElement`，它表示“可被运行时直接消费的值”，而不是专门的虚拟节点对象。

它覆盖的核心语义包括：

- `Node`
- 字符串、数字、布尔值
- `null` / `undefined`
- 返回可渲染值的函数
- 这些值的数组

因此当编辑器里显示 `(): LaniaJsxElement` 时，可以直接把它理解成“这个组件返回一段运行时可渲染的结果”。

## 5. FC / TSX 正式主路径

### 5.1 事件

DOM 事件和组件事件统一使用 `onXxx`：

```tsx
<button onClick={submit} />
<child-card onToggle={handleToggle} />
<button onClick={{ handler: submit, modifiers: { stop: true } }} />
```

规则：

- 事件修饰符在 `FC` 中推荐使用对象型事件绑定（`modifiers`）。
- 组件标签上的 `onXxx` 会被当作组件事件；需要父传回调时请用 `props={{ ... }}` 或非 `on` 前缀的字段名。
- `once` / `capture` / `passive` 属于 `listener` 选项，不属于 `modifiers`。
- `enter`、`key:*`、`system:*` 只能用于键盘事件（`keydown` / `keyup` / `keypress`）。
- `click={...}`、`click.stop={...}` 不属于 `FC` 标准 TSX 主路径；旧式
  `directive-extended` 语法已移除，请改用 `onClick` 或 `on={{ click: fn }}`。

修饰符执行顺序：`key:*` / `system:*` 过滤 → `stop` / `prevent` / `self` / `enter` → 用户 handler，
任一过滤失败即短路。

### 5.2 DOM 属性与双向绑定

单向 DOM 属性写入直接使用标准 JSX props：

```tsx
<input value={draft()} />
<input checked={checked()} />
<input model={draft} />
<input model={{ target: draft, modifiers: { trim: true } }} />
```

规则：

- `value={...}` / `checked={...}` 是正式单向写入主路径。
- 双向绑定主路径使用 `model={signal}`（裸写法）或 `model={{ target, modifiers }}`（对象写法）。
- 裸写法要求传入可写源：`signal()` 句柄或 `{ value }` 对象；
  只读的 `computed()` 不能作为绑定目标。
- `bind:*`、`model:*` 不再属于 `FC` 标准 TSX 主路径。

### 5.2.1 props 解构

支持在组件体顶层解构 props：

```tsx
type CardProps = {
  title: string;
  count: number;
};

export default defineComponent(function Card(props: CardProps) {
  const { title, count: total } = props;
  return (
    <div>
      {title}
      {total}
    </div>
  );
});
```

编译期会把解构后的名字直接映射回实例上的 prop getter：

- `title` -> `this.title`
- `count: total` -> `this.count`（`total` 只是本地别名）
- 对象简写 `{ title }` -> `{ title: this.title }`

因此依赖分析仍然能看到 `__prop_title` / `__prop_count`，prop 变化时只会更新对应 slot。

支持的形态：

```tsx
const {
  title = 'fallback',
  user: { name, age = 0 },
  ...rest
} = props;
```

- 默认值：`(this.title ?? 'fallback')`；prop 选项的 `default` 会在信号初始化时先落地，
  因此两者同时存在时以选项 `default` 为准；
- 嵌套：`this.user?.name`，只在 `user` 整体替换时更新；
- rest：生成剩余 prop 的 getter 视图，保持响应性；
- 计算属性名仍然编译报错。

支持的类型声明：

- 内联对象类型：`props: { title: string }`
- 同文件 `type Props = {...}`
- 同文件 `interface Props {...}`，包括 `extends`
- 上述类型的交叉类型
- 相对路径导入的具名类型：`import type { CardProps } from './card-props'`

当前不支持的写法：

- 非相对路径（包名 / 路径别名）导入的 props 类型
- 需要类型检查器才能展开的形态（`Pick<T, K>`、泛型实例化等）

替代写法：

```tsx
// 默认值
<div>{props.title ?? 'fallback'}</div>

// 嵌套字段
<div>{props.user?.name}</div>

// 需要复用一组值时，显式列出 props
const { title, count } = props;
```

### 5.3 `use`

```tsx
<div use={{ tooltip: options }} />
```

规则：

- 正式主路径是 `use={{ name: value }}`。
- 已注册指令是主路径，inline directive definition 仅保留兼容。
- `use` / `model` 的对象写法 / `attr` / `on` / 对象型事件绑定当前只支持对象字面量、静态 key、无 spread、无计算属性名。
  `model` 的裸写法（`model={signal}`）不走这条规则。

### 5.3.1 `attr` 批量属性

一次声明多个属性，每个 key 展开成独立的属性绑定槽位。

```tsx
<img attr={{ alt: alt(), 'data-state': state(), loading: 'lazy' }} />

<div attr={{ 'data-index': index, 'aria-label': label() }} />
```

规则：

- key 支持标识符与字符串字面量，因此 `data-*` / `aria-*` 可直接书写。
- 每个 key 独立成为一个 slot，按属性精确更新，不会整体重写。
- 依赖只追踪各属性表达式实际读取的 signal。
- 不支持 spread（`...rest`）与计算属性名。

### 5.3.2 `on` 批量事件

一次声明多个事件监听。

```tsx
<button on={{ click: onClick, keydown: onEnterKey }}>提交</button>

<div on={{ 'my:event': onCustom }} />
```

规则：

- 等价于逐个书写 `onClick` / `onKeydown`，编译后各自成为独立事件槽位。
- key 支持自定义事件名（含 `:`）。
- 不支持 spread 与计算属性名。

### 5.4 类名与样式

```tsx
<section class="card" className={['panel', { active: visible() }]} />
<section
  style="color: red;"
  style={['color: blue;', { width: `${width()}px` }]}
/>
```

规则：

- `className={...}` 支持字符串、对象、数组，并会和静态 `class` 合并。
- `style={...}` 支持字符串、对象、数组，并会和静态 `style` 合并。
- `class` 仍可作为兼容属性使用，但 `FC` 主路径推荐 `className`。
- `class:*` / `style:*` 不再属于 `FC` 标准 TSX 主路径（旧式 `directive-extended` 语法已移除）。

### 5.5 原始 HTML

```tsx
<div html={html`<strong>ready</strong>`} />
```

规则：

- `html={...}` 用于原始 HTML 写入。
- 它不能和同一元素上的静态或动态子节点同时出现。
- 默认不承担运行时消毒职责。

### 5.6 条件、列表与增强组件

当前推荐直接使用增强组件表达结构语义：

```tsx
<When value={visible()} fallback={<p>Hidden</p>}>
  <p>Visible</p>
</When>

<Each value={items()} fallback={<p>Empty</p>}>
  {(item) => <li>{item}</li>}
</Each>
```

常见增强组件包括：

- `When`
- `Switch` / `Case` / `Match` / `Default`
- `Each`
- `Dynamic`
- `Teleport`
- `KeepAlive`
- `Transition` / `TransitionGroup`
- `LazyLoad`
- `ErrorBoundary`
- `Suspense`
- `Await`
- `Virtual`

详细能力与约束请看 `enhanced-components.md`，阶段收敛目标见 `stages.md`。

### 5.6.1 多组件文件

一个 `.lania.tsx` 可以声明多个组件：

```tsx
const Child = defineComponent(function Child(props: { label: string }) {
  return <span>{props.label}</span>;
});

const Parent = defineComponent(function Parent(props: { title: string }) {
  return (
    <div>
      <h2>{props.title}</h2>
      <Child label="nested" />
    </div>
  );
});

export default Parent;
```

编译规则：

- 文件里每个组件都会生成独立的类产物；
- `export default` 指向的组件是模块默认导出（编译入口），没有默认导出时取第一个组件；
- 其余组件按名字同时具名导出，可以按需 `import { Child } from './x.lania'`。

### 5.6.2 island 标记

在父组件模板里给子组件声明水合优先级：

```tsx
<SearchBox client:visible query={this.query()} />
<HeavyChart client:idle />
```

`client:*` 不会作为 prop 传递；SSR 时子组件用自己的 `static render()` 输出内容，
客户端由 `hydrateIslands()` 按优先级接管。详见 `ssr-hydration.md`。

### 5.7 表单关联

默认情况下组件是普通自定义元素，不参与原生表单提交。需要参与时显式声明：

```tsx
import { signal, defineComponent, useFormValue } from '@lania-v/runtime';

export default defineComponent(function CredentialField() {
  const account = signal('');

  // 组件对外暴露的表单值
  useFormValue(() => account.value);

  return (
    <input
      value={account.value}
      onInput={(event) => (account.value = event.target.value)}
    />
  );
});
```

编译产物会额外生成：

- `static formAssociated = true`，让浏览器在 upgrade 时把组件纳入表单；
- 一个 effect updater，在 `account` 变化时调用 `_setFormValue(...)`。

因此组件会出现在 `form.elements` 中，`new FormData(form)` 也会带上当前值
（键名取宿主元素的 `name` 属性）。`null` / `undefined` 会被视为“不上报”；
布尔值上报为 `'on'` / 不上报。

校验参与原生表单校验：

```tsx
const valid = signal(false);

useFormValidity(() =>
  valid.value ? true : { valid: false, message: '请输入有效值' }
);
```

`true` / `false` 表示是否通过；`{ valid: false, message }` 会映射到
`ElementInternals.setValidity({ customError: true }, message)`。

注意：

- `useFormValue` / `useFormValidity` 只能接受单表达式 getter
  （`() => expr` 或 `() => { return expr; }`）。
- 它们是编译期 API，未收录进编译产物；在未编译的运行时里直接调用会抛错。

## 6. 当前边界

当前可以明确的结论：

- `FC / TSX` 主路径已经收口，可作为正式文档入口使用。
- `.lania.tsx` 编译失败会带源码定位信息，并透传到 Vite overlay。
- `.lania.tsx` 的模块输出会保留「业务 import + 被编译产物引用到的模块级声明 + 组件类」。
  未被引用到的模块级声明不会进入产物；需要复用的辅助逻辑仍建议放到兄弟 `.ts` 模块再 import
  （参考 `playground/todo/src/todo-shared.ts`、`playground/login/src/login-storage.ts`）。
- 组件类上的静态配置（如 ``Component.styles = css`...` ``、
  `Component.renderMode = 'light'`）会保留并排在 class 定义之后，
  可以继续写在 `.lania.tsx` 内。
- 复杂增强组件组合、SSR / Hydration 和兼容层行为，优先以测试与 playground 为准。
