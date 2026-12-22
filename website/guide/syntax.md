# 语法参考

这一页是 `.lania.tsx`（组件）与 `.lania.ts`（模块）的**语法清单**：文件规则、表达式规则、全部属性形态，以及编译器会直接拒绝的写法。

各项绑定的运行时语义（例如 class 的归一化顺序、style 的覆盖规则、指令的生命周期）见 [模板与绑定](/guide/templates)。

## 文件与模块

| 规则     | 说明                                                                                |
| -------- | ----------------------------------------------------------------------------------- |
| 扩展名   | 必须是 `.lania.tsx`（组件）或 `.lania.ts`（模块），由 Vite 插件按 `tsxInclude` 拦截 |
| 组件声明 | 每个 `defineComponent(...)` 调用编译出一个继承 `ReactiveElement` 的类               |
| 默认导出 | 默认导出就是该组件类；父组件用 `import Card from './Card.lania.tsx'` 引入           |
| 返回值   | 组件函数必须返回**单个** JSX 元素或 fragment（`<>...</>`）                          |
| 多个组件 | 一个文件可以定义多个组件，未导出组件的标签名按声明推断                              |
| 辅助函数 | 放在 `.ts` 文件里再 import；模块输出只保留被编译产物引用到的声明                    |

多个根节点会被拒绝：

```tsx
return (<p>a</p><p>b</p>);   // ❌ component must return a JSX element or fragment
return (<><p>a</p><p>b</p></>); // ✅
```

## 组件函数的两个区域

```tsx
export default defineComponent(function Demo(props: DemoProps) {
  // ── setup 区：顶层语句会被收集为实例字段 ──
  const count = signal(0);
  const double = computed(() => count.value * 2);
  const label = 'count'; // 普通值 → 本地绑定
  onMount(() => console.log('mounted'));

  // ── 模板区：return 的 JSX 会被编译成模板 IR ──
  return (
    <p>
      {label}: {double.value}
    </p>
  );
});
```

对应关系：

| setup 区写法                                | 编译结果                                      |
| ------------------------------------------- | --------------------------------------------- |
| `const count = signal(0)`                   | 实例字段 `this.count`（Signal）               |
| `const double = computed(...)`              | 实例字段 `this.double`（Computed）            |
| `const label = 'count'`                     | 本地绑定（不会变成实例 Signal 字段）          |
| `onMount()` / `onUpdated()` / `onCleanup()` | 生命周期槽（compile-only 标记）               |
| `props`                                     | 属性快照，每个 prop 的 getter 回读同名 Signal |

`.lania.*` 中 signal 绑定支持裸读写（`count` / `count = 1`），编译产物仍是实例字段（组件内）
或模块变量（`.lania.ts`），读写被改写为 `.value` 访问。

setup 区的语句不会在每次更新时重跑；模板区的表达式才会随依赖变化重新求值。

## 表达式规则

### 读取 `.value` 即订阅，引用即传值

```tsx
<p>{count.value}</p>   // ✅ 读取值，并订阅 count
<p>{count}</p>     // ✅ 在 .lania.* 中同样按值读取并订阅（裸读写）
<p>{double}</p>    // ✅ 同上
```

`.lania.tsx` 与 `.lania.ts` 中，`signal` / `computed` 的绑定可以裸读写（写 `count` 等价
于 `count.value`，写 `count = 1` 等价于 `count.value = 1`）；`.value` 写法保持兼容。详见
[响应式基础 · 裸信号读写（`.lania.*`）](/guide/reactivity#裸信号读写-lania)。

模板表达式里读到的 Signal / 对象状态路径由**编译器静态收集**，写进 `renderPlan` 的绑定表。因此：

- 表达式要能静态定位依赖，动态下标会截断到最后一个静态前缀；
- 不要在模板里把 Signal 解构或提前取出再使用；
- 依赖为空且可求值的表达式会被优化成静态值。

```ts
const state = reactive({ list: [{ name: 'a' }] });

state.list[0].name; // 稳定路径，可精确订阅
state.list[index].name; // 动态下标 → 截断到 list
```

### 结构表达式 vs 结构节点

| 写法                                           | 编译结果                                 |
| ---------------------------------------------- | ---------------------------------------- |
| `{cond ? <A /> : <B />}`                       | `ExpressionIR`：依赖变化时整体重算该位置 |
| `{cond && <A />}`                              | `ExpressionIR`                           |
| `{items.value.map((item) => <li>{item}</li>)}` | `ListIR`：走列表渲染路径                 |
| `<When when={cond.value}>`                     | `IfIR`：分支被保留，切换时不重建无关分支 |
| `<Each items={items.value} key={...}>`         | `ListIR`：带显式 key 与 `fallback`       |

结论：三种写法都能编译，但**需要保留分支内部状态、需要稳定 key、需要 fallback 时，用增强组件**。

### 可静态分析的形状

`model` 的对象写法、`use`、事件对象必须是**对象字面量**，编译器需要在编译期读出 `target` / `handler` / `modifiers` 这些键：

```tsx
<input model={{ target: draft }} />        // ✅
<input model={draft} />                    // ✅ 裸写法：直接绑定可写源
<input model={binding} />                  // ❌ 对象写法要求字面量
<button onClick={{ handler: fn, modifiers: { stop: true } }} />  // ✅
```

对象字面量里暂不支持 spread 和计算属性名。

## 属性语法

### 普通属性与 property

```tsx
<input value={draft.value} placeholder="type here" />
<button disabled={!ready.value}>submit</button>
```

编译器会区分普通 attribute、DOM property（`value`、`checked`、`selected` 等）、事件与指令，并按目标选择写入方式。

### `class` / `className`

```tsx
<section
  className="card"
  class={[
    'panel',
    { active: isActive(), disabled: !ready.value },
    tone.value === 'danger' && 'panel--danger',
  ]}
/>
```

字符串、数组、对象三种形态可混用，并与静态 `class` 合并；`null` / `undefined` / `false` 被忽略。

### `style`

```tsx
<div
  style="color: red;"
  style={[{ width: `${width.value}px` }, { '--accent': color.value }]}
/>
```

支持字符串、对象、数组；camelCase 会转 kebab-case；`--*` 原样保留；数值不自动补单位。

### 原始 HTML

```tsx
import { html } from '@lania-v/runtime';

const content = html`<strong>${title()}</strong>`;

<article html={content} />;
```

`html` 只接受 `html\`...\`` 创建的品牌值，且不能与同一元素的子节点同时出现。

### 事件

```tsx
<button onClick={() => (count.value = 1)} />
<button onClick={{ handler: save, modifiers: { stop: true, prevent: true } }} />
<button onClick={{ handler: save, listener: { capture: true, passive: true } }} />
<input onKeyDown={{ handler: submit, modifiers: { enter: true } }} />
```

| 修饰符                                   | 行为                                        |
| ---------------------------------------- | ------------------------------------------- |
| `stop`                                   | `stopPropagation()`                         |
| `prevent`                                | `preventDefault()`                          |
| `self`                                   | 仅当 `event.target === event.currentTarget` |
| `enter`                                  | 仅键盘 `Enter`                              |
| `key:*` / `keys: ['a', 'b']`             | 仅当 `event.key` 匹配                       |
| `system:ctrl` / `shift` / `alt` / `meta` | 仅对应系统键按下                            |
| `left` / `middle` / `right`              | 仅对应鼠标键                                |

对象写法里的修饰符与后缀写法等价：`modifiers: { enter: true }` 会降级为 `key:enter`，`keys` 接受字符串字面量数组。

带 `listener` 的监听不参与事件委托，以保留 `once` / `passive` / `capture` 语义。

### 双向绑定：`model`

```tsx
<input model={title} />
<input model={{ target: count, modifiers: { number: true } }} />
<input type="checkbox" model={{ target: ready, prop: 'checked' }} />
<input model={{ source: { get: () => draft.value, set: (v) => (draft.value = v) } }} />
```

| 键          | 说明                                                   |
| ----------- | ------------------------------------------------------ |
| 裸写法      | `model={sig}`，直接绑定一个可写源，等价于 `target`     |
| `target`    | 显式绑定一个可写源，适合搭配 `modifiers` / `prop` 使用 |
| `source`    | 绑定自定义读写对，适合非 Signal 状态                   |
| `prop`      | `value`（默认）/ `checked` / `selected`                |
| `modifiers` | `trim` / `number` / `lazy`                             |

裸写法要求传入可写源：`signal()` 句柄或 `{ value }` 对象；
只读的 `computed()` 不能作为绑定目标。

### `ref`

```tsx
const inputRef = box<HTMLInputElement>();

<input ref={inputRef} />
<input ref={(element) => console.log(element)} />
```

组件上的 `ref` 收到的是 `expose()` 暴露的对象。

### 自定义指令

```tsx
<div use={{ watermark: { text: label.value } }} />
```

指令需要用 `registerDirective('watermark', { mounted, updated, unmounted })` 注册。

## 组件标签

```tsx
import Card from './Card.lania.tsx';

<Card title="hello" count={count.value} onSelect={(id) => select(id)}>
  <p>slot content</p>
</Card>;
```

| 写法                  | 含义                                                              |
| --------------------- | ----------------------------------------------------------------- |
| `title="hello"`       | 作为 prop 写入组件实例的 Signal                                   |
| `count={count.value}` | 动态 prop                                                         |
| `onSelect={fn}`       | 回调 prop（不是 `emit`）                                          |
| `ref={ref}`           | 接收 `expose()` 的公开面                                          |
| 子节点                | 成为宿主的 light DOM / childBindings，不自动进入 `props.children` |
| `{...obj}`            | spread **仅支持组件标签**，原生元素上会报错                       |
| `client:idle` 等      | Island 标记，不作为 prop 传递                                     |

原生元素上使用 spread 会被拒绝：

```tsx
<div {...rest} />        // ❌ spread: Spread attributes are only supported on component tags
<Card {...rest} />       // ✅
```

## 增强组件标签

增强组件由编译器识别，不是普通函数组件：

```tsx
<When when={visible.value} fallback={<p>hidden</p>}>
  <p>visible</p>
</When>

<Each items={items.value} key={(item) => item.id} fallback={<p>empty</p>}>
  {(item) => <li>{item.title}</li>}
</Each>

<Switch value={tab.value}>
  <Case value="a"><PanelA /></Case>
  <Default><PanelB /></Default>
</Switch>
```

完整清单与每个组件的 props 见 [增强组件 API](/api/enhanced-components)。

## 不支持的指令写法

`lania-v` 的属性语法是标准 JSX，外加 `onClick.stop` 这类事件名后缀修饰符。旧式指令写法会在编译期抛出 `Legacy TSX directive syntax "..." is not supported in standard TSX mode`，按下表改写：

| 旧写法                                    | 替代写法                                                                        |
| ----------------------------------------- | ------------------------------------------------------------------------------- |
| `model:value.trim={x}` / `bind:value={x}` | `model={ { target: x, modifiers: { trim: true } } }` 或 `value={x}` + `onInput` |
| `class:active={cond}`                     | `class={ { active: cond } }`                                                    |
| `style:width.px={n}`                      | `style={ { width: n + 'px' } }`                                                 |
| `use:name={value}`                        | `use={ { name: value } }`                                                       |
| `on:close={fn}`                           | `onClose={fn}`                                                                  |
| `click.stop={fn}`                         | `onClick={ { handler: fn, modifiers: { stop: true } } }`                        |
| `if={cond}`                               | `<When when={cond}>...</When>`                                                  |

## 编译期硬约束

| 写法                                                 | 结果                        |
| ---------------------------------------------------- | --------------------------- |
| 多个根节点                                           | 报错，需用 fragment 包裹    |
| 原生元素上 spread                                    | 报错，spread 只允许组件标签 |
| `html` 与子节点并存                                  | 报错                        |
| `model` 对象写法 / `use` / 事件对象不是对象字面量    | 报错                        |
| 对象字面量里的 spread / 计算属性名                   | 不支持                      |
| 使用 `model:` / `class:` / `use:` / `on:` 等旧式指令 | 报错                        |
| 在未编译的普通 `.ts` 中调用 `onMount` 等             | compile-only 错误           |
| 包名或路径别名导入的 props 类型                      | 不做类型展开                |
| `Pick<T, K>`、泛型实例化等需要类型检查的 props 类型  | 不支持                      |

## SFC 布局模式（`.lania`）

`.lania` 单文件提供逻辑/模板/样式的强制分层，**模板零新语法**（与 TSX 模板同口径）：

```lania
<script lang="ts">
// 从 reactivity-lania 入口导入：signal 按裸值类型使用（裸读写，无需 .value）
import { defineComponent, signal } from '@lania-v/runtime/reactivity-lania';

export default defineComponent(function Counter() {
  let count = signal(0);
  const inc = () => {
    count = count + 1;
  };
  // 返回"暴露给模板的接口"（显式契约），而不是返回 JSX
  return { count, inc };
});
</script>

<!-- 顶层剩余内容即模板，必须是单个 JSX 根元素 -->
<button onClick={inc}>count: {count}</button>

<style>
button { padding: 4px 8px; }
</style>
```

规则：

- 深度 0 的 `<script>` / `<style>` 行首标签作为块提取，允许多块依序合并；
- 模板必需且单根；script 可选，有则须 `export default defineComponent(命名函数)`；
- style 编译进组件 `styles`（Shadow DOM 自动隔离，无需 scoped），本期纯 CSS，
  `lang` 属性预留但忽略；
- 模板内容里不能出现**行首**的 `<script>` / `<style>` 元素（会被识别为块）；
  需要时缩进或在前面包一层根元素。
- signal 裸读写与 `.lania.tsx` 同规则（可写信号用 `let`；`.value` 写法兼容；
  `model={ { target: sig } }` 传句柄本身）；裸值类型来自
  `@lania-v/runtime/reactivity-lania` 入口。
- 产物与 `.lania.tsx` 汇合同一 IR 管线（signals / slotAllocation / updaterGeneration 等价）。

## 与 React JSX 的差异

| 维度        | React             | lania-v                                                             |
| ----------- | ----------------- | ------------------------------------------------------------------- |
| JSX 产物    | VNode / Fiber     | 真实 DOM 节点、组件元素或增强组件结果                               |
| 组件函数    | 每次更新重新执行  | 只在挂载时执行一次，之后由 Updater 写 Slot                          |
| 条件 / 列表 | 任意表达式        | 推荐增强组件；三元与 `&&` 会被当作表达式节点                        |
| 引用 Signal | —                 | 必须读取 `count.value` 才订阅                                       |
| 属性写法    | 标准 JSX          | 标准 JSX + `class` / `style` / `model` / `use` / `html` 对象协议    |
| `children`  | `props.children`  | 子节点是 light DOM；需要 `props.children` 请显式传 `children={...}` |
| `ref`       | DOM 或 forwardRef | DOM 元素，或组件的 `expose()` 公开面                                |
| 样式作用域  | 依赖 CSS 方案     | Shadow DOM + `Component.styles`                                     |

## 速查卡

```tsx
// 文本
{count.value}

// 属性 / property
id="x"  value={draft.value}  disabled={!ready.value}

// class
class="a"  class={{ a: cond }}  class={['a', { b: cond }]}

// style
style="color: red"  style={{ width: `${w.value}px`, '--gap': gap.value }}

// HTML
html={html`<b>${text.value}</b>`}

// 事件
onClick={fn}  onClick={{ handler: fn, modifiers: { stop: true } }}

// 双向绑定
model={{ target: draft, modifiers: { trim: true } }}

// 引用
ref={inputRef}

// 指令
use={{ watermark: { text: 'x' } }}

// 条件 / 列表
<When when={cond.value} fallback={<Empty />} />
<Each items={items.value} key={(item) => item.id} />

// 组件
<Card title="hi" onSelect={fn}>{child}</Card>

// 组件暴露
expose(props, { focus: () => inputRef?.focus() });
```

## 下一步

- [模板与绑定](/guide/templates)：每个绑定的运行时语义。
- [条件与列表](/guide/control-flow)：增强组件的完整用法。
- [工程配置](/guide/configuration)：Vite 插件与编译选项。
