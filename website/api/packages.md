# 包与导出入口

这一页说明每个包负责什么、应该从哪里导入，以及不同入口的边界。

## 包结构

```text
packages/
├── shared/          跨包共享协议
├── compiler-core/   协议无关编译核心
├── compiler-tsx/    .lania.tsx 编译入口
├── reactivity/      响应式核心（Signal / Scheduler / Resource / Selector）
├── runtime/         框架运行时（组件宿主 + DOM + SSR）
├── advanced/        增强组件（When / Each / KeepAlive / Transition …）
└── vite-plugin/     Vite 集成
```

## `@lania-v/runtime`

运行时核心。业务代码通常只需要根入口。

### 子路径

| 子路径                                  | 内容                                        | 典型用途        |
| --------------------------------------- | ------------------------------------------- | --------------- |
| `@lania-v/runtime`                      | 全部公共运行时 API                          | 业务代码        |
| `@lania-v/runtime/dev`                  | 强制开启调试                                | 开发 / 测试     |
| `@lania-v/runtime/prod`                 | 强制关闭调试                                | 生产验证        |
| `@lania-v/runtime/core`                 | Context / Debug / Env / UniqueId            | 上下文、调试    |
| `@lania-v/runtime/reactivity`           | Signal / Memo / Effect / watch / Scheduler  | 响应式 API      |
| `@lania-v/runtime/reactivity-lania`     | `.lania.*` 的裸值类型视图                   | `.lania.*` 文件 |
| `@lania-v/runtime/advanced`             | 增强组件（When / Each / KeepAlive / ...）   | 增强组件        |
| `@lania-v/runtime/component`            | 组件宿主 / 样式 / 事件 / 渲染值类型         | 组件层          |
| `@lania-v/runtime/dom`                  | Slot / Updater / 指令 / class / style / ref | DOM 绑定        |
| `@lania-v/runtime/render`               | DOM 渲染 / SSR / DSD / Hydration            | 渲染与 SSR      |
| `@lania-v/runtime/jsx-runtime`          | JSX 运行时与类型                            | 类型声明        |
| `@lania-v/runtime/component/transition` | Transition 宿主与注册表                     | 增强组件基建    |
| `@lania-v/runtime/component/lifecycle`  | Boundary / KeepAlive 注册表                 | 增强组件基建    |
| `@lania-v/runtime/advanced`             | 增强组件 / 信号追踪 / devtools overlay      | 增强组件        |
| `@lania-v/runtime/internal`             | 内部辅助入口                                | 集成层          |
| `@lania-v/runtime/testing`              | 测试状态重置                                | 单元测试        |

### 根入口

```ts
export * from '@lania-v/shared';

export * from './core';
export * from './component';
export * from './dom/class-value';
export * from './dom/directives';
export * from './dom/html-value';
export * from './dom/ref';
export * from './dom/slot-pool';
export * from './dom/slot-table';
export * from './dom/slots';
export * from './dom/style-value';
export * from './dom/updaters';
export * from './render';
export * from './dev/hmr';
```

根入口**只包含** core / component / dom / render 四类基础能力。响应式 API 与增强组件
分别位于 `@lania-v/runtime/reactivity` 与 `@lania-v/runtime/advanced` 二级入口：

```ts
import { defineComponent, createRoot } from '@lania-v/runtime';
import { createSignal, createEffect } from '@lania-v/runtime/reactivity';
import { When, Each } from '@lania-v/runtime/advanced';
```

对象型状态请使用 `@lania-v/runtime/internal` 的 `createReactive()`；单一值用 `createSignal()`。

### 为什么有 `dev` / `prod`

```ts
import '@lania-v/runtime/dev'; // setDevEnvironmentOverride(true)
import '@lania-v/runtime/prod'; // setDevEnvironmentOverride(false)
```

打包器可能无法可靠注入 `__DEV__`。这两个入口用于：

- 测试环境强制开启调试事件；
- 生产构建强制关闭调试；
- 排除环境判断带来的不确定性。

`package.json` 也提供条件导出：

```json
{
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "development": "./dist/entry/index.dev.js",
      "production": "./dist/entry/index.prod.js",
      "import": "./dist/index.js"
    }
  }
}
```

### `core`

```ts
import {
  createContext,
  provideContext,
  isDevEnvironment,
  warning,
  assert,
  createUniqueId,
} from '@lania-v/runtime/core';
```

包含：

- Context；
- 调试 hooks；
- 环境判断；
- 唯一 ID。

### `reactivity`

```ts
import { createSignal } from '@lania-v/runtime/reactivity';
```

响应式核心随 runtime 一起分发，但**不从一级入口导出**，必须显式按此子路径引入。

### `reactivity-lania`

`.lania.tsx` / `.lania.ts` 文件专用入口：运行时与 `reactivity` 相同，只是类型上
`createSignal` / `createMemo` 返回裸值 `T`、`watch` 接受裸 source（编译器会改写为 `.value` 访问）。

```ts
import {
  createSignal,
  createMemo,
  watch,
} from '@lania-v/runtime/reactivity-lania';
```

### `component`

```ts
import {
  defineComponent,
  createRoot,
  bindSlots,
  ReactiveElement,
  css,
} from '@lania-v/runtime/component';
```

包含：

- 组件宿主；
- 事件系统；
- 样式工具；
- 渲染值类型契约（`EnhancedRenderable` 等）。

增强组件（`When` / `Each` / `Suspense` / `KeepAlive` / `Transition`）位于 `@lania-v/runtime/advanced` 二级入口。

### `dom`

```ts
import {
  TextSlot,
  SlotTable,
  SimpleUpdater,
  registerDirective,
  createRef,
} from '@lania-v/runtime/dom';
```

适合编写自定义 Slot / Updater 或指令。

### `render`

```ts
import {
  renderToString,
  renderToStringWithDeclarativeShadow,
  hydrateIslands,
} from '@lania-v/runtime/render';
```

### `jsx-runtime`

```ts
import {
  jsx,
  jsxs,
  jsxDEV,
  Fragment,
  type LaniaJsxElement,
  type LaniaIntrinsicElementProps,
  type LaniaNativeIntrinsicElements,
  type LaniaEnhancedIntrinsicElements,
  type LaniaEventProps,
} from '@lania-v/runtime/jsx-runtime';
```

`jsx` / `jsxs` 直接返回可渲染值，不创建 VNode。

类型导出用于 `jsx.d.ts`：

```ts
declare namespace JSX {
  type Element = import('@lania-v/runtime/jsx-runtime').LaniaJsxElement;

  interface IntrinsicElements
    extends import('@lania-v/runtime/jsx-runtime').LaniaNativeIntrinsicElements,
      import('@lania-v/runtime/jsx-runtime').LaniaEnhancedIntrinsicElements {}
}
```

### `advanced`

```ts
import {
  isTracking,
  trackSignals,
  linkTrackedSignals,
  installDevtoolsOverlay,
} from '@lania-v/runtime/advanced';
```

### `internal`

```ts
import {
  createBoundaryHost,
  createErrorBoundaryHost,
  createSuspenseBoundaryHost,
  withRuntimeScope,
  withContextHost,
  withDomHost,
} from '@lania-v/runtime/internal';
```

供编译器产物与高级集成使用，不保证跨版本稳定。

### `testing`

```ts
import { resetRuntimeTestState } from '@lania-v/runtime/testing';

afterEach(() => resetRuntimeTestState());
```

清空：

- 指令注册表；
- KeepAlive slot 缓存；
- Boundary 状态；
- Transition 注册表。

## `@lania-v/runtime/advanced`

增强组件入口。`When` / `Each` / `Switch` / `Suspense` / `KeepAlive` / `Transition` 等都从这里导入。

```tsx
import {
  Each,
  KeepAlive,
  Suspense,
  Transition,
  When,
} from '@lania-v/runtime/advanced';
```

这些组件依赖 runtime 的 host / slot / lifecycle 基础设施，因此**不进入 runtime 一级入口**：

- 使用增强组件时，从 `@lania-v/runtime/advanced` 导入即可，无需额外安装包；
- runtime 一级入口保持精简，只携带基础能力；
- SSR 的 `ssrRenderEnhancedBoundary` 等底层能力留在 runtime 内部。

## 对象状态：`createReactive`

深层对象状态从 runtime 内部入口使用，不再有独立的 `@lania-v/store` 包：

```ts
import { createReactive } from '@lania-v/runtime/internal';

const state = createReactive({ user: { name: 'Ada' }, list: [] });
state.value.user.name;            // 路径级订阅
state.set('user.name', 'Grace');  // 按路径不可变更新
state.snapshot(); / state.hydrate(next); / state.dispose();
```

`createReactive` 不是公共业务 API：它走 `@lania-v/runtime/internal`，由编译器按对象状态句柄识别。

| API                              | 作用                                                                 |
| -------------------------------- | -------------------------------------------------------------------- |
| `createReactive(initial)`        | 深层对象状态：`state.value.x` 按路径精确订阅，`.set(path, v)` 路径写 |
| `isReactive(value)`              | 判断是否为对象状态句柄                                               |
| `state.peek()` / `state.reset()` | 无订阅读取 / 恢复初始值                                              |
| `state.snapshot()` / `hydrate()` | 整份快照 / 恢复                                                      |
| `state.dispose()`                | 清空订阅与路径版本                                                   |
| `state.pathVersion(path)`        | 取某路径的版本号 signal；编译器生成的静态依赖即来自它                |

派生值用 `createMemo()`，批量写入用 `batch()`，状态的组织与共享用 `createContext()` / `provideContext()`。

## `@lania-v/runtime/reactivity`

响应式核心，随 runtime 分发，但**独立于 runtime 一级入口**。

```ts
import {
  createSignal,
  createMemo,
  createEffect,
  watch,
  batch,
  tick,
  untrack,
  readonly,
  isSignal,
  onCleanup,
} from '@lania-v/runtime/reactivity';
```

| 子路径                        | 内容                                                                          |
| ----------------------------- | ----------------------------------------------------------------------------- |
| `@lania-v/runtime/reactivity` | Signal / Memo / Effect / watch / batch / tick / untrack / readonly / isSignal |
| `@lania-v/runtime/internal`   | `trackSignals` / `linkTrackedSignals` / `isTracking`（编译器与 updater 使用） |

- 该入口**不从 runtime 一级导出**，必须显式 `import { ... } from '@lania-v/runtime/reactivity'`；
- `@lania-v/runtime` 一级入口只保留 core / component / dom / render；
- dev/prod 判定通过 `setDevEnvironmentOverride()` 与 runtime 保持同步。

## `@lania-v/shared`

编译器与运行时共享的稳定契约。

```ts
import {
  LANIA_VERSION,
  ENHANCED_COMPONENT_NAMES,
  ENHANCED_COMPONENT_REGISTRY,
  ENHANCED_COMPONENT_REGISTRY_LIST,
  ENHANCED_CONTRACT_PROTOCOL,
  ENHANCED_CONTRACT_VERSION,
  getEnhancedComponentRegistryEntry,
  getRequiredEnhancedParentComponentName,
  isEnhancedComponentName,
} from '@lania-v/shared';
```

| 导出                               | 说明               |
| ---------------------------------- | ------------------ |
| `LANIA_VERSION`                    | 版本常量           |
| `ENHANCED_COMPONENT_NAMES`         | 所有增强组件名     |
| `ENHANCED_COMPONENT_REGISTRY`      | 注册表对象         |
| `ENHANCED_COMPONENT_REGISTRY_LIST` | 注册表列表         |
| `ENHANCED_CONTRACT_PROTOCOL`       | `'lania.enhanced'` |
| `ENHANCED_CONTRACT_VERSION`        | `'0.1-draft'`      |

## `@lania-v/compiler-core`

协议无关的编译核心。

```ts
import {
  runComponentCompilerPipeline,
  createCompilerCore,
  generateComponentRenderCode,
  generateSSRCode,
  lowerProgramToComponentIR,
  analyzeComponentDependencies,
  allocateComponentSlots,
  generateComponentUpdaters,
  type ComponentIR,
  type CompilerPlugin,
  type CompilerPluginOptions,
  type CompilerProgram,
} from '@lania-v/compiler-core';
```

### 目录职责

| 目录          | 职责                                         |
| ------------- | -------------------------------------------- |
| `ast`         | 统一 AST                                     |
| `ir`          | Component IR、模板 lowering、render bindings |
| `analysis`    | 依赖分析、跨组件分析                         |
| `plan`        | Slot 分配、Updater 生成                      |
| `codegen`     | Render / SSR 代码生成                        |
| `transform`   | 模板与表达式优化                             |
| `diagnostics` | 源码定位                                     |
| `pipeline`    | 管线与插件                                   |

## `@lania-v/compiler-tsx`

`.lania.tsx` 编译入口。

```ts
import {
  compileFunctionComponentTsx,
  compileFunctionComponentTsxToModule,
  compileFunctionComponentTsxModule,
  emitFunctionComponentTsxModule,
  createCompiledTsxModuleMap,
  createTsxCompiler,
  parseFunctionComponentTsx,
  analyzeTsxBindingName,
  type CompiledTsxFunctionComponent,
  type CompiledTsxModule,
} from '@lania-v/compiler-tsx';
```

### 目录职责

| 目录       | 职责                       |
| ---------- | -------------------------- |
| `syntax`   | TSX 预处理与绑定语法归一化 |
| `parse`    | 函数组件、模板、表达式解析 |
| `analysis` | 绑定名分类                 |
| `compile`  | 编译入口与模块输出         |

## `@lania-v/vite-plugin`

```ts
import { laniaFcVitePlugin, laniaVitePlugin } from '@lania-v/vite-plugin';
```

详见 [Vite 插件](/api/plugin)。

## 依赖关系

```text
@lania-v/vite-plugin
  ├── @lania-v/compiler-tsx
  │     ├── @lania-v/compiler-core
  │     │     └── @lania-v/shared
  │     └── @lania-v/shared
  └── @lania-v/runtime
        └── @lania-v/shared
```

运行时**不依赖编译器**。编译产物的运行依赖只有：

- `@lania-v/runtime`
- `@lania-v/shared`

## tree-shaking 与 sideEffects

`package.json` 中：

```json
{
  "sideEffects": false
}
```

例外：

```json
{
  "sideEffects": ["./dist/entry/index.dev.js", "./dist/entry/index.prod.js"]
}
```

因为这两个入口在导入时设置开发环境覆盖。

业务构建通常只需要：

```ts
import { createSignal, defineComponent } from '@lania-v/runtime';
```

## 版本

```ts
import { LANIA_VERSION } from '@lania-v/shared';

LANIA_VERSION; // '0.0.0'
```

所有包版本由 changesets 统一管理。
