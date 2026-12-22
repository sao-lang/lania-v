<!-- markdownlint-disable MD013 -->

# 代码精讲：细粒度更新系统的完整链路

> 本文逐行拆解四条链：**建链期（编译）**、**触发期（运行）**、**优化期（模板/updater 收敛）**与**卸载期（订阅解绑）**。
> 目标不是罗列 API，而是让你能看到“一行代码调用下一行代码”的真实路径。
> 所有行号以当前仓库源码为准；产物示例取自 `compile-preview-out/LoginPage.*`。

## 0. 先建立总图

```text
建链期：
.lania.tsx
  → compileFunctionComponentTsx()
  → parseFunctionComponentTsx()
  → runComponentCompilerPipeline()
      → lowerProgramToComponentIR()
      → analyzeComponentDependencies()
      → allocateComponentSlots()
      → generateComponentUpdaters()
      → generateComponentRenderCode()
  → generateClassComponentCode()
  → emitFunctionComponentTsxModule()
  → 产物 _renderAndMount() 里的 deps.add + registerSlot + registerRuntimeUpdater
  → ReactiveElement / SlotTable / signal.updaters

触发期：
signal.set()
  → commit()
  → scheduler.scheduleSignal(updater.job)
  → queueMicrotask(flush)
  → flush() → job()
  → updater.run()
  → updater.commit()
  → slot.write()
  → DOM

优化期（插在建链期内部）：
optimizeComponentTemplate()  依赖分析之前
  → 静态 signal 内联 / computed 内联 / 常量折叠
  → slot packing → rebuildRenderPlan()
optimizeComponentUpdaters()  第一次 updater 生成之后
  → analyzeExpressionMerges()
  → 重新 generateComponentUpdaters()

卸载期：
产物 disconnectedCallback()
  → watch stop
  → super.disconnectedCallback()
      → __fcOnCleanup()
      → _unbindTrackedSignals()
          → signal.updaters.delete(job)
  → 重新连接时 connectedCallback() 反向重建
```

一句话：**建链期把“谁依赖谁、写到哪个 slot”写进产物；触发期只按这些边执行；优化期在产物生成前收紧边的数量；卸载期把这些边从 signal 上摘掉。**

---

# 第一部分：建链期，逐行精讲

## 1. Vite 入口：`packages/vite-plugin/src/index.ts`

`compileFcModule()` 是 `.lania.tsx` 进入编译器的入口。

```ts
82  const compileFcModule = (
83    fileName: string,
84    code: string,
85    options: LaniaFcVitePluginOptions,
86    includeDebugTrace: boolean,
87    hotReload: boolean
88  ) => {
89    const compiled = compileFunctionComponentTsxModule(fileName, code, {
90      plugins: options.compilerPlugins,
91      hotReload,
92    });
```

| 行    | 逐行解释                                                                                  |
| ----- | ----------------------------------------------------------------------------------------- |
| 82-88 | 函数签名。五个参数分别是文件名、源码、插件配置、是否注入调试快照、是否启用 HMR setup。    |
| 89    | **链路起点**：调用 `compileFunctionComponentTsxModule()`，从 TSX 编译子系统拿到模块代码。 |
| 90    | 把用户配置的 `compilerPlugins` 透传给编译器，插件钩子会插在 pipeline 的阶段边界上。       |
| 91    | `hotReload` 决定是否把 setup 输出成可重跑方法；这会影响 HMR 时状态能否重建。              |

拿到模块代码后，还要做一次 TS 转译：

```ts
45  const transpileModuleCode = (
46    sourceFileName: string,
47    moduleCode: string,
48    jsx: ts.JsxEmit | undefined = undefined,
49    transpileFileName: string = sourceFileName
50  ): LaniaTransformResult => {
53    const transpiled = ts.transpileModule(moduleCode, {
54      compilerOptions: {
55        target: ts.ScriptTarget.ES2022,
56        module: ts.ModuleKind.ESNext,
57        jsx,
58        jsxImportSource: '@lania-v/runtime',
59        sourceMap: true,
60        inlineSources: true,
61        experimentalDecorators: true,
62        useDefineForClassFields: false,
63      },
64      fileName: transpileFileName,
65    });
```

| 行  | 逐行解释                                                                                              |
| --- | ----------------------------------------------------------------------------------------------------- |
| 53  | 用 TypeScript 编译器 API 做最小转译；这不是框架编译，只是把生成的 TS 模块变成 JS。                    |
| 57  | `jsx` 由调用方传入 `ts.JsxEmit.ReactJSX`（见 `:121`），配合 `:58` 的 `jsxImportSource` 指向 runtime。 |
| 62  | `useDefineForClassFields: false` 保证类字段用赋值语义，兼容编译产物中的字段初始化顺序。               |
| 121 | `return transpileModuleCode(fileName, moduleCode, ts.JsxEmit.ReactJSX);` 完成最终转换。               |

**调用关系**：`compileFcModule()` → `compileFunctionComponentTsxModule()` → `compileFunctionComponentTsx()` → `runComponentCompilerPipeline()`。

---

## 2. TSX 编译门面：`compiler-tsx/src/compile/function-component.ts`

```ts
55  export const compileFunctionComponentTsx = (
56    fileName: string,
57    source: string,
58    options: CompilerPluginOptions = {}
59  ): CompiledTsxFunctionComponent => {
60    try {
61      // 先把 TSX 源码压成统一 Program，再交给 compiler-core 继续做 lowering/codegen。
62      const parsed = parseFunctionComponentTsx(fileName, source);
63      const pipeline = runComponentCompilerPipeline(parsed.program, options);
64
65      if (pipeline.components.length === 0) {
66        throw new Error(
67          'Compiler pipeline did not produce a component artifact.'
68        );
69      }
70
71      // 一个文件可以声明多个组件，每个组件都会落成独立的类产物。
72      // 开发态把 setup 输出成可重跑的方法，HMR 换实现时才能重建 setup 状态。
73      const componentClasses = pipeline.components.map((artifact) => ({
74        className: artifact.component.name,
75        classCode: generateClassComponentCode(artifact.component, {
76          hotReload: options.hotReload === true,
77        }),
78      }));
```

| 行    | 逐行解释                                                                                                              |
| ----- | --------------------------------------------------------------------------------------------------------------------- |
| 62    | `parseFunctionComponentTsx()` 把 TSX 解析成 `CompilerProgram` 与组件声明；这是 compiler-tsx 的职责边界。              |
| 63    | **关键交接点**：把统一 Program 交给 `compiler-core` 的 pipeline，之后不再有 TSX 专属语义。                            |
| 65-69 | 防御性检查：没有任何组件产物说明输入或插件出了问题。                                                                  |
| 73-78 | 对每个组件调用 `generateClassComponentCode()`，把 IR + renderPlan 变成类代码字符串；`hotReload` 影响 setup 输出形态。 |

返回对象里最重要的几个字段：

```ts
86    return {
87      className: parsed.component.name,
88      classNames: componentClasses.map((entry) => entry.className),
89      program: parsed.program,
90      componentAst: parsed.component,
91      ir: entryArtifact.component,
92      staticHtml: entryArtifact.component.renderPlan.staticHtml,
93      textBindings: entryArtifact.component.renderPlan.textBindings,
94      renderCode: entryArtifact.renderCode,
95      classCode: entryClass.classCode,
96      componentClasses,
97      ssrCode: entryClass.classCode.ssrCode,
98    };
```

| 行    | 逐行解释                                                                        |
| ----- | ------------------------------------------------------------------------------- |
| 91    | `ir` 就是 `ComponentIR`，后面所有依赖、slot、updater 信息都在这里。             |
| 92-93 | `staticHtml` 和 `textBindings` 来自 `renderPlan`，它们是静态骨架 + 动态槽位表。 |
| 94    | `renderCode` 是 render codegen 产物。                                           |
| 95    | `classCode` 是最终要写进模块的类源码。                                          |

---

## 3. 编译主管线：`compiler-core/src/pipeline/index.ts`

```ts
69  export const runComponentCompilerPipeline = (
70    program: CompilerProgram,
71    options: CompilerPluginOptions = {}
72  ): CompilerPipelineResult => {
73    const plugins = options.plugins ?? [];
74    // 程序级插件最先执行，让后续 lowering/分析基于插件修正后的 AST 工作。
75    applyProgramPlugins(program, plugins);
76
77    const components = lowerProgramToComponentIR(program).map((component) => {
78      // 先做模板级改写和静态优化，再进入依赖分析，保证分析基于最终 IR。
79      applyTemplateTransformPlugins(component, plugins);
80      optimizeComponentTemplate(component);
81      applyBeforeAnalyzePlugins(component, plugins);
82      component.dependencyAnalysis = analyzeComponentDependencies(component);
```

| 行    | 逐行解释                                                                                       |
| ----- | ---------------------------------------------------------------------------------------------- |
| 75    | 程序级插件先跑，允许在 lowering 前修正 AST。                                                   |
| 77    | `lowerProgramToComponentIR()` 把程序里的组件声明降级为 `ComponentIR[]`。                       |
| 79-81 | 模板变换 → 静态优化 → 分析前插件；保证后面的分析基于最终 IR。                                  |
| 82    | **依赖分析落盘**：`analyzeComponentDependencies()` 的结果写回 `component.dependencyAnalysis`。 |

继续往下是 slot 和 updater 的规划：

```ts
128    applyAfterAnalyzePlugins(component, plugins);
129    // slot 分配先于 updater 生成，后者需要知道每种绑定最终映射到哪些 slot。
130    component.slotAllocation = allocateComponentSlots(component);
131    component.updaterGeneration = generateComponentUpdaters(component);
132    // 合并 updater 后需要重新生成一次，确保 render plan 看到的是最新结果。
133    optimizeComponentUpdaters(component);
134    component.updaterGeneration = generateComponentUpdaters(component);
```

| 行  | 逐行解释                                                          |
| --- | ----------------------------------------------------------------- |
| 130 | `allocateComponentSlots()` 给所有动态位置分配稳定的 `slotIndex`。 |
| 131 | 第一次生成 updater 计划。                                         |
| 133 | `optimizeComponentUpdaters()` 合并可合并的表达式组。              |
| 134 | 合并后重新生成 updater 计划，保证后续 codegen 看到最新结果。      |

然后筛选运行时真正要注册的 updater：

```ts
158    component.renderPlan.runtimeUpdaters = component.updaterGeneration.updaters
159      .filter((updater) =>
160        updater.slotIndices.length === 0
161          ? updater.kind === 'effect'
162          : updater.slotIndices.every((slotIndex) =>
163              runtimeRenderableSlotIndices.has(slotIndex)
164            )
165      )
166      .flatMap((updater): RenderRuntimeUpdaterPlan[] => {
167        const kind = toRenderRuntimeUpdaterKind(updater.kind);
```

| 行      | 逐行解释                                                                       |
| ------- | ------------------------------------------------------------------------------ |
| 158-165 | 只保留能在挂载期执行的 updater；effect 无 slot 也保留。                        |
| 166-167 | 把内部 `GeneratedUpdaterKind` 映射成 render 阶段认识的类型，事件绑定被过滤掉。 |

最后产出 artifact：

```ts
193    const artifact = {
194      component,
195      renderCode: generateComponentRenderCode(component),
196    };
197
198    applyArtifactPlugins(artifact, plugins);
199    return artifact;
```

| 行  | 逐行解释                                                                                                                         |
| --- | -------------------------------------------------------------------------------------------------------------------------------- |
| 195 | `generateComponentRenderCode()` 内部调用 `codegen/render/generate.ts` 的 `generateRenderCode()`，产出 `_renderAndMount()` 源码。 |
| 198 | 产物插件最后加工，然后返回给 compiler-tsx。                                                                                      |

---

## 4. 依赖分析：`analysis/dependency/component-analysis.ts`

依赖分析的输出结构：

```ts
42  export const emptyDependencyAnalysis = (): DependencyAnalysisIR => {
43    return {
44      entries: [],
45      signalToSlotMap: {},
46      signalToUpdaterMap: {},
47      computedDependencyChain: {},
48      effectDependencyChain: {},
49      deepPathReads: {},
50      storePathReads: {},
51      crossComponentAnalysis: {
52        componentUsages: [],
53        highFrequencyUpdaters: [],
54        updaterPriorities: {},
55        splitPoints: [],
56      },
57    };
58  };
```

| 行    | 逐行解释                                                                                                    |
| ----- | ----------------------------------------------------------------------------------------------------------- |
| 44    | `entries` 是依赖条目的主列表，每条记录“哪个 updater 依赖哪些 signal”。                                      |
| 45-46 | 两个反向索引：`signal → slot` 与 `signal → updater`。                                                       |
| 47-48 | computed / effect 的依赖链，用于递归展开到叶子 signal。                                                     |
| 49-50 | 深层路径读取与 store 路径读取，供 codegen 生成 `__laniaInternal.pathVersionSignal(this.form, [...])` 依赖。 |
| 51-56 | 跨组件分析，服务于优先级和拆分决策。                                                                        |

分析入口：

```ts
60  export const analyzeComponentDependencies = (
61    component: ComponentIR
62  ): DependencyAnalysisIR => {
```

| 行    | 逐行解释                                                                                     |
| ----- | -------------------------------------------------------------------------------------------- |
| 60-62 | 输入是已经 lowering 完的 `ComponentIR`，输出是完整的依赖画像；它不改 IR 结构，只填分析结果。 |

关键集合初始化：

```ts
102   const entries: DependencyEntryIR[] = [];
103   const signalToSlotMap = createNumberSetRecord();
104   const signalToUpdaterMap = createRecordSet();
105   const computedDependencyChain = createRecordSet();
106   const effectDependencyChain = createRecordSet();
107   const deepPathReads = createPathRecord();
108   const storePathReads = createPathRecord();
109   const propNames = new Set(component.props.map((prop) => prop.name));
110   const signalNames = new Set(component.signals.map((signal) => signal.name));
111   const computedNames = new Set(
112     component.computed.map((computed) => computed.name)
113   );
```

| 行      | 逐行解释                                                                     |
| ------- | ---------------------------------------------------------------------------- |
| 102-108 | 初始化所有索引容器；后面的模板遍历会把读到的数据填进去。                     |
| 109-113 | 收集 props / signals / computed 名字，表达式分析据此判断一个读取是不是依赖。 |

---

## 5. Slot 分配：`compiler-core/src/plan/slots.ts`

文件头说清楚了 slot 的定位：

```ts
1  /**
2   * slot 分配。
3   *
4   * 这个阶段的目标，是把模板里所有“需要运行时定位/更新”的位置统一编号。
5   * 编号后的结果会被后续 updater 规划、render codegen 和运行时挂载共同消费。
...
13   * 由于后续 render/codegen/runtime 都以 slotIndex 作为共同坐标，
14   * 这里不仅是在“编号”，也是在建立组件更新系统的最小寻址单元。
```

模板索引的最大值计算（注意局部坐标系）：

```ts
93  const getMaxTemplateSlotIndex = (nodes: TemplateIRNode[]): number => {
94    let max = -1;
95
96    nodes.forEach((node) => {
97      if (node.type === 'ExpressionIR') {
98        max = Math.max(max, node.slotIndex);
99        return;
100     }
101
102     if (node.type === 'IfIR') {
103       // 条件块只有自身在根模板里占 slot；块内子树使用块自己的局部坐标系
104       // （path 与 slot 都相对块模板），不能混进根模板的 slot 分配。
105       max = Math.max(max, node.slotIndex);
106       return;
107     }
```

| 行      | 逐行解释                                                                  |
| ------- | ------------------------------------------------------------------------- |
| 97-100  | 文本插值槽直接用 lowering 阶段确定的索引。                                |
| 102-106 | 条件块只在根模板占一个 slot；块内部有独立坐标系，避免父子 slot 编号冲突。 |

属性槽分配：

```ts
132  const allocateAttributeSlot = (
133    attribute: DynamicAttributeIR,
134    element: ElementIR,
135    slotIndex: number
136  ): AllocatedSlotIR => {
137    // 这里会把分配结果回写到节点上，供后续 updater/codegen 直接复用。
138    attribute.slotIndex = slotIndex;
139
140    return {
141      slotIndex,
142      type: 'attribute',
143      path: attribute.path,
144      name: attribute.name,
145      expression: attribute.expression,
146      // Attribute names can contain `-` (e.g. aria-*, data-*); keep updater names JS-identifier-safe.
147      updater: `updateAttr_${getPathToken(element.path)}_${sanitizeIdentifierToken(attribute.name)}`,
148    };
149  };
```

| 行  | 逐行解释                                                        |
| --- | --------------------------------------------------------------- |
| 138 | **回写**：把 `slotIndex` 写回 IR 节点，后续阶段不再反查模板树。 |
| 141 | `slotIndex` 成为跨编译/运行的唯一坐标。                         |
| 147 | 生成稳定的 updater 方法名，例如 `updateAttr_0_2_1_class`。      |

模板槽分配：

```ts
214  const allocateTemplateSlots = (
215    nodes: TemplateIRNode[],
216    allocated: AllocatedSlotIR[],
217    nextSlotIndexRef: { value: number }
218  ): void => {
219    nodes.forEach((node) => {
220      // 模板级 slot 已经在 lowering 时确定索引，这里只负责转成统一分配记录。
221      if (node.type === 'ExpressionIR') {
222        allocated.push({
223          slotIndex: node.slotIndex,
224          type: 'text',
225          path: node.path,
226          expression: node.expression,
227          updater: `updateSlot${node.slotIndex}`,
228        });
229        return;
230      }
```

| 行      | 逐行解释                                                          |
| ------- | ----------------------------------------------------------------- |
| 220-229 | 文本插值被分配为 `text` 类型 slot，updater 名形如 `updateSlot1`。 |

---

## 6. Updater 生成：`compiler-core/src/plan/updaters.ts`

依赖条目回查：

```ts
56  const getEntryByUpdater = (
57    component: ComponentIR,
58    updaterName: string
59  ): DependencyEntryIR | undefined => {
60    // slot 分配阶段只知道 updater 名称，这里回查依赖分析结果补齐依赖元信息。
61    return component.dependencyAnalysis.entries.find(
62      (entry) => entry.updater === updaterName
63    );
64  };
```

| 行    | 逐行解释                                                                                 |
| ----- | ---------------------------------------------------------------------------------------- |
| 61-63 | slot 阶段只生成 updater 名字；这里用名字回查 `dependencyAnalysis.entries` 拿到依赖列表。 |

computed 依赖递归展开：

```ts
82  // computed 可以继续依赖 computed，因此展开必须递归到叶子 signal。
83  // 只展开一层会把中间 computed 名字留给 codegen，而 signalBindingMap 里没有这些名字，
84  // 最终既不生成 `.deps.add(...)`，运行时也就永远不会订阅到底层 signal。
85  const resolveLeafDependencies = (
86    computedDependencyChain: Record<string, string[]>,
87    computedNames: ReadonlySet<string>,
88    name: string,
89    chain: ReadonlySet<string> = new Set<string>()
90  ): string[] => {
91    if (!computedNames.has(name)) {
92      return [name];
93    }
94
95    if (chain.has(name)) {
96      // 循环引用的 computed 链在此截断，避免无限展开。
97      return [];
98    }
99
100    const nextChain = new Set(chain).add(name);
101
102    return (computedDependencyChain[name] ?? []).flatMap((dependency) =>
103      resolveLeafDependencies(
104        computedDependencyChain,
105        computedNames,
106        dependency,
107        nextChain
108      )
109    );
110  };
```

| 行      | 逐行解释                                                                          |
| ------- | --------------------------------------------------------------------------------- |
| 91-93   | 不是 computed，说明已经是叶子 signal，直接返回名字。                              |
| 95-98   | 循环引用时截断，防止无限递归。                                                    |
| 102-109 | 递归展开每个中间 computed，直到叶子 signal；这是 `.deps.add()` 能正确生成的前提。 |

生成 slot updater：

```ts
112  const createSlotUpdater = (
113    component: ComponentIR,
114    slot: AllocatedSlotIR
115  ): GeneratedUpdaterIR => {
116    const entry = getEntryByUpdater(component, slot.updater);
117    const computedNames = new Set(
118      component.computed.map((computed) => computed.name)
119    );
120
121    if (slot.type === 'event') {
122      // 事件绑定只在挂载期执行，不参与 signal 驱动更新。
123      // 因此事件 slot 虽然也进入统一 updater 清单，但 phase 固定为 mount。
124      return {
125        name: slot.updater,
126        kind: 'event-binding',
127        source: 'slot',
128        phase: 'mount',
129        slotIndices: [slot.slotIndex],
130        dependencies: [],
131        expression: slot.expression ?? '',
132      };
133    }
```

| 行      | 逐行解释                                                           |
| ------- | ------------------------------------------------------------------ |
| 116     | 用 updater 名回查依赖条目。                                        |
| 117-119 | 准备 computed 名字集合，供后续依赖展开用。                         |
| 121-133 | 事件绑定不参与 signal 更新，固定为 mount phase，不生成运行时订阅。 |

---

## 7. Render codegen：`compiler-core/src/codegen/render/generate.ts`

这里是“把 renderPlan 拼成源码字符串”的地方：

```ts
93    const createRuntimeUpdaterDeclaration = (
94      updaterName: string,
95      expression: string,
96      slotReference: string,
97      dependencies: readonly string[],
98      priority: string,
99      ctor: 'SimpleUpdater' | 'ConditionUpdater' = 'SimpleUpdater',
100     autoRegister = false
101   ): string => {
102     // updater 依赖既可能直接来自 signal，也可能来自 store 路径；这里统一展开。
103     const dependencyLines = dependencies.flatMap((dependency) => {
104       const direct = signalBindingMap[dependency];
105       if (typeof direct === 'string') {
106         return [`${updaterName}.deps.add(${direct});`];
107       }
108
109       const store = storeBindingMap[dependency];
110       if (typeof store === 'string') {
112       }
113
114       return [];
115     });
116
117     return [
118       // 生成的 updater 构造代码保持“先声明，再补依赖，再按需注册”的固定顺序。
119       `const ${updaterName} = new ${ctor}(() => (${expression}), ${slotReference}, '${priority}', this._scheduler, this._slotTable);`,
120       ...dependencyLines,
121       ...(autoRegister ? [`this.registerRuntimeUpdater(${updaterName});`] : []),
122     ].join('\n');
123   };
```

| 行      | 逐行解释                                                                                                             |
| ------- | -------------------------------------------------------------------------------------------------------------------- |
| 103-107 | 普通 signal 依赖生成 `updater.deps.add(signal)`。                                                                    |
| 109-112 | 对象状态路径依赖经 `parseStoreBinding` 解析成 `__laniaInternal.pathVersionSignal(this.store, [...])` 后加入 `deps`。 |
| 119     | **核心生成语句**：构造 updater，注入 evaluate 函数、目标 slot、优先级、scheduler、slotTable。                        |
| 120     | 插入 `.deps.add(...)` 行，这就是编译期依赖边变成运行时代码的地方。                                                   |
| 121     | 视情况插入 `registerRuntimeUpdater()`。                                                                              |

---

## 8. 模块输出：`compiler-tsx/src/compile/module-output.ts`

统一导入块：

```ts
297  const createLaniaTsxModuleCode = (
298    className: string,
299    classCode: string,
300    classNames: readonly string[],
301    runtimeBindings: readonly string[] = TSX_RUNTIME_BINDINGS,
302    advancedBindings: readonly string[] = TSX_ADVANCED_RUNTIME_BINDINGS,
303    reactivityBindings: readonly string[] = TSX_REACTIVITY_RUNTIME_BINDINGS
304  ): string => {
305    const exportedNames = classNames.length > 0 ? classNames : [className];
306    // 仅当生成代码真的引用了内部能力时才注入对应 import，避免每个产物都多一条无用依赖。
307    const internalBindings = TSX_INTERNAL_RUNTIME_BINDINGS.filter((binding) =>
308      classCode.includes(`${binding}(`)
309    );
310
311    return [
312      createRuntimeBindingBlock('__lania', '@lania-v/runtime', runtimeBindings),
313      createRuntimeBindingBlock(
314        '__laniaReactivity',
315        '@lania-v/runtime/reactivity',
316        reactivityBindings
317      ),
```

| 行      | 逐行解释                                                                                                                  |
| ------- | ------------------------------------------------------------------------------------------------------------------------- |
| 307-309 | 只在类代码真的用到内部能力时才注入 `__laniaInternal` import。                                                             |
| 312-317 | 统一生成 runtime 与 reactivity 的命名空间导入 + 解构，保证生成代码中的 `TextSlot`、`SimpleUpdater`、`signal` 等名字可用。 |

最终模块组装：

```ts
540  export const emitFunctionComponentTsxModule = (
541    fileName: string,
542    source: string,
543    compiled: CompiledTsxFunctionComponent
544  ): CompiledTsxFunctionComponentModule => {
545    // 先保留用户原始 import，再拼接运行时代码与编译后的组件类定义。
547    const preambleCode = extractNonRuntimeImports(fileName, source);
548    const userRuntimeBindings = collectUserRuntimeBindings(fileName, source);
549    const classCode = normalizeModelObjectUpdaters(
550      compiled.componentClasses.map((entry) => entry.classCode.code).join('\n\n')
551    );
558    const moduleCode = [
559      preambleCode,
560      preservedCode.before,
561      createLaniaTsxModuleCode(
562        compiled.className,
563        classCode,
564        compiled.classNames,
565        mergeBindingNames(TSX_RUNTIME_BINDINGS, userRuntimeBindings.root),
```

| 行      | 逐行解释                                                                |
| ------- | ----------------------------------------------------------------------- |
| 547     | 保留用户业务 import。                                                   |
| 548     | 收集用户显式导入的 runtime API，合并到统一前导，避免重复或 undefined。  |
| 549-551 | 拼接所有组件类代码，并做一次格式收口。                                  |
| 558-565 | 组装最终模块：业务 import + 保留语句 + runtime 前导 + 类代码 + export。 |

---

## 9. 对照产物：`compile-preview-out/LoginPage.classBody.ts`

这是前面所有步骤生成的真实代码。逐行读它，建链期就闭环了。

### 9.1 挂载与 slot 创建

```ts
67    protected _renderAndMount(): void {
68      const mounted = mountStaticTemplate(this.renderRoot, __LoginPage_staticTemplate, { hydrate: true });
69      reflectInitialProps(this);
70      const slot1Node = resolveTextSlotNode(mounted, 1, [0, 3, 1, 1, 0]);
71      const slot1 = this.registerSlot(new TextSlot(slot1Node, 1));
72      this._slots[1] = slot1.node;
```

| 行  | 逐行解释                                                                             |
| --- | ------------------------------------------------------------------------------------ |
| 68  | 用编译期 hoist 的静态模板挂载（或 hydration 复用），返回可解析逻辑路径的 `mounted`。 |
| 70  | 用 `slotIndex = 1` 和路径 `[0,3,1,1,0]` 找到真实 Text 节点。                         |
| 71  | 创建 `TextSlot` 并通过 `registerSlot()` 注册到 `SlotTable`。                         |
| 72  | 把节点存到 `_slots`，供 debug / 结构型场景读取。                                     |

### 9.2 updater 构造与依赖注入

```ts
158      const updateSlot1 = new SimpleUpdater(() => this.form.passwordVisible ? '隐藏' : '显示', slot1, 'normal', this._scheduler, this._slotTable);
159      updateSlot1.deps.add(__laniaInternal.pathVersionSignal(this.form, ["passwordVisible"]));
```

| 行  | 逐行解释                                                                                      |
| --- | --------------------------------------------------------------------------------------------- |
| 158 | 构造 `SimpleUpdater`：evaluate 是按钮文案的条件表达式，目标是 `slot1`，优先级 `normal`。      |
| 159 | 注入依赖：对象状态路径 `passwordVisible` 通过 `pathVersion` 取到版本号 signal 并加入 `deps`。 |

### 9.3 首轮写入与运行时注册

```ts
211      const applyInitialBindings = () => {
212        slot1.write(this.form.passwordVisible ? '隐藏' : '显示');
213        slot4.write((this.status() === 'submitting') ? '正在登录…' : '登 录');
```

| 行      | 逐行解释                                         |
| ------- | ------------------------------------------------ |
| 211-213 | 首屏不经过调度器，直接写 slot 初始值，避免闪烁。 |

```ts
262      const restoreHydrationSignalUpdaters = () => {
263        this.registerRuntimeUpdater(updateSlot1);
264        this.registerRuntimeUpdater(updateSlot4);
```

| 行      | 逐行解释                                                              |
| ------- | --------------------------------------------------------------------- |
| 262-264 | 把 updater 注册到宿主；宿主会在合适时机调用 `attach()` 建立真实订阅。 |

---

## 10. 宿主装配：`reactive-element.ts` 与 `slot-table.ts`

`registerSlot()`：

```ts
603   protected registerSlot<TSlot extends Slot>(slot: TSlot): TSlot {
604     this._slotTable.register(slot);
605     return slot;
606   }
```

| 行  | 逐行解释                                                |
| --- | ------------------------------------------------------- |
| 604 | 委托给 `SlotTable.register()`，以 `slot.index` 为 key。 |

`SlotTable.register()`：

```ts
18  export class SlotTable {
19    private readonly slots = new Map<number, Slot>();
20    private dirtyBits = 0n;
21
22    register<TSlot extends Slot>(slot: TSlot): TSlot {
23      this.slots.set(slot.index, slot);
24      return slot;
25    }
```

| 行  | 逐行解释                                                         |
| --- | ---------------------------------------------------------------- |
| 19  | `index → Slot` 映射，运行环境按 slotIndex 找节点。               |
| 20  | `bigint` 脏位，一个 slot 占一位。                                |
| 23  | 注册时以 `slot.index` 为 key，完成编译期索引到运行时对象的绑定。 |

`registerRuntimeUpdater()`：

```ts
589   protected registerRuntimeUpdater(updater: Updater): void {
590     this._runtimeUpdaters.push(updater);
591
592     // effect 语义要求挂载后先执行一次，否则像表单值这类"只写不读"的副作用永远不会落地。
593     if ((updater as { kind?: unknown }).kind === 'effect') {
594       updater.dirty = true;
595     }
596
597     if (this._isConnectedFlag) {
598       updater.attach();
599     }
600   }
```

| 行      | 逐行解释                                                           |
| ------- | ------------------------------------------------------------------ |
| 590     | 存入宿主维护的 `_runtimeUpdaters` 数组。                           |
| 593-595 | effect 类型先标脏，保证至少执行一次。                              |
| 597-599 | 如果已连接，立刻 `attach()`，把 updater 的 job 注册到各个 signal。 |

`BaseUpdater.attach()` 完成最后的订阅：

```ts
150   attach(): void {
151     if (this.attached) {
152       return;
153     }
154
155     if (this.deps.size === 0 && this.slots.length > 0) {
156       this.discoverDeps();
157     }
158
159     this.attached = true;
160
161     for (const signal of this.deps) {
162       // 每个 updater 都把同一个 job 注册到依赖 signal，上游变更时统一进入调度器。
163       signal.updaters.add(this.job);
164     }
165   }
```

| 行      | 逐行解释                                                                          |
| ------- | --------------------------------------------------------------------------------- |
| 155-157 | 编译期没分析出依赖时，首轮用 `trackSignals()` 兜底发现一次。                      |
| 161-164 | **建链期的终点**：遍历 `deps`，把 `this.job` 加入每个 signal 的 `updaters` 集合。 |

---

# 第二部分：触发期，逐行精讲

## 11. Signal：`signal.ts`

### 11.1 创建 signal

```ts
540  export const signal = <T>(
541    initialValue: T,
542    scheduler: Scheduler = defaultScheduler
543  ): Signal<T> => {
544    let currentValue = initialValue;
545    // 这里返回类型上是 Set<Job>，实际用 CompactJobSet 以优化小集合性能。
546    const updaters = new CompactJobSet<Job>() as unknown as Set<Job>;
547    // 路径级版本 signal：每条被读取过的路径各有一个版本号，写入时只通知相关路径。
548    const pathVersions = new Map<string, Signal<number>>();
```

| 行  | 逐行解释                                                               |
| --- | ---------------------------------------------------------------------- |
| 544 | 当前值闭包保存，外部拿不到裸引用。                                     |
| 546 | **订阅者集合**：注意存的是 `Job`，稍后会看到它就是 `BaseUpdater.job`。 |
| 548 | 路径级版本信号，支持 `sig.value.user.name` 这类细粒度订阅。            |

### 11.2 `set()` 与 `commit()`

```ts
658    const commit = (
659      nextValue: T,
660      changedPath: readonly (string | number)[] = []
661    ): T => {
662      // 使用 Object.is 确保 NaN 等边界值行为一致
663      if (Object.is(currentValue, nextValue)) {
664        return toReadonlyValue(currentValue);
665      }
666
667      const previousValue = currentValue;
668      currentValue = nextValue;
669
670      // 值换了引用后，旧视图里缓存的路径实例不再代表当前树，
671      // 清空缓存让后续读取重建视图，避免读到视图构建时的旧快照。
672      viewCache.clear();
```

| 行      | 逐行解释                                         |
| ------- | ------------------------------------------------ |
| 663-665 | 第一层等值短路；值没变直接返回，不产生任何调度。 |
| 667-668 | 保存旧值、写入新值。                             |
| 672     | 清空路径视图缓存，避免读到旧树快照。             |

```ts
683      // 路径写入只通知受影响的路径；整体替换通知所有路径。
684      if (changedPath.length === 0) {
685        notifyPath([], previousValue, nextValue);
686      } else {
687        notifyPathVersion(changedPath);
688      }
689
690      // set 只“通知”，具体执行时机交给 scheduler（避免深层嵌套 set 造成同步抖动）
691      for (const updater of updaters) {
692        scheduler.scheduleSignal(updater, getSignalPriority());
693      }
694
695      return toReadonlyValue(currentValue);
696    };
```

| 行      | 逐行解释                                                                                      |
| ------- | --------------------------------------------------------------------------------------------- |
| 684-688 | 整体替换走 `notifyPath`，路径写入走 `notifyPathVersion`。                                     |
| 691     | 遍历订阅者集合。                                                                              |
| 692     | **触发期起点**：调用 `scheduler.scheduleSignal()`，传入的是 `updater`（即 job）和当前优先级。 |
| 695     | 返回只读视图，防止外部通过引用绕过 `set`。                                                    |

`setSignal()` 只是参数归一化，最终也调用 `commit()`：

```ts
698    const setSignal = ((...args: unknown[]) => {
699      // 两个及以上参数视为路径写入：`sig.set('user.name', v)` / `sig.set(['user','name'], v)`。
700      if (args.length > 1) {
701        const [first, ...rest] = args;
702        const segments: (string | number)[] =
703          typeof first === 'string' && rest.length === 1
704            ? first
705                .split('.')
706                .map((segment) =>
707                  /^\d+$/.test(segment) ? Number(segment) : segment
708                )
```

| 行      | 逐行解释                                                    |
| ------- | ----------------------------------------------------------- |
| 699-708 | 识别 `set('user.name', v)` 这类路径写入，把点路径拆成数组。 |
| 714-725 | 路径写入调用 `commit(applyPathValue(...), segments)`。      |
| 728-730 | 普通写入调用 `commit(first)`。                              |

---

## 12. Scheduler：`scheduler.ts`

### 12.1 入队

```ts
103    schedule(job: Job, priority: SchedulerPriority = NORMAL): void {
104      const bucket = this.queue.get(priority);
105
106      if (bucket) {
107        const sizeBefore = bucket.size;
108        bucket.add(job);
109
110        if (bucket.size !== sizeBefore) {
111          this.pendingJobs += 1;
112        }
113      }
123      this.ensureScheduled();
124    }
125
126    scheduleSignal(job: Job, priority: SchedulerPriority = NORMAL): void {
127      this.schedule(job, priority);
128    }
```

| 行      | 逐行解释                                                               |
| ------- | ---------------------------------------------------------------------- |
| 104     | 按优先级取对应的 `Set<Job>` 桶。                                       |
| 108     | `Set` 去重：同一 job 在一个 tick 内多次入队只执行一次。                |
| 111     | 维护 `pendingJobs`，避免每次遍历所有桶。                               |
| 123     | 尝试安排一次 flush。                                                   |
| 126-128 | `scheduleSignal()` 是 signal 侧使用的薄封装，直接转发到 `schedule()`。 |

### 12.2 微任务 flush

```ts
344    private ensureScheduled(): void {
345      if (
346        this.batchDepth > 0 ||
347        this.scheduled ||
348        this.isFlushing ||
349        !this.hasQueuedJobs()
350      ) {
351        return;
352      }
353
354      this.scheduled = true;
355      // 在微任务中批量 flush，同步多次 schedule 会自动合并
356      queueMicrotask(() => this.flush());
357    }
```

| 行      | 逐行解释                                                        |
| ------- | --------------------------------------------------------------- |
| 346-349 | 批处理中、已安排、flush 中、无任务——四种情况都不重复安排。      |
| 356     | **批处理点**：用微任务把同一栈内的多次 `set` 合并成一次 flush。 |

### 12.3 执行队列

```ts
186    flush(): void {
187      if (this.isFlushing) {
188        return;
189      }
190
191      this.scheduled = false;
192      this.isFlushing = true;
201      try {
202        while (this.hasQueuedJobs()) {
203          // 先跑普通优先级队列，再跑生命周期与 effect（确保 signal 先落地，再更新视图/副作用）
206          for (const priority of PRIORITY_ORDER) {
207            const priorityQueue = this.queue.get(priority);
208
209            if (!priorityQueue || priorityQueue.size === 0) {
210              continue;
211            }
212
213            const jobs = [...priorityQueue];
214            priorityQueue.clear();
215            this.pendingJobs -= jobs.length;
216
217            for (const job of jobs) {
218              job();
219            }
220          }
```

| 行      | 逐行解释                                                                   |
| ------- | -------------------------------------------------------------------------- |
| 187-189 | 防止 flush 重入。                                                          |
| 202     | while 循环消费“当前快照”之外的后续任务；flush 期间新增的任务下一轮再处理。 |
| 206-211 | 按 `immediate → high → normal → low → idle` 顺序取桶。                     |
| 213-215 | **快照**：先复制数组再清空桶，保证执行期间新增 job 不插入当前轮次。        |
| 218     | **真正执行 job**。这个 job 就是 `BaseUpdater.job`。                        |

---

## 13. Updater：`dom/updaters.ts`

### 13.1 job 是什么

```ts
41  export abstract class BaseUpdater<T = unknown> implements Updater {
42    readonly debugId = nextUpdaterDebugId++;
43    readonly deps = new Set<Signal<any>>();
44    dirty = false;
45    private attached = false;
46    private hasCommitted = false;
47    private depsDiscovered = false;
48    private previousValue: unknown = undefined;
49    private readonly job = () => {
50      this.markDirty();
51      // signal 通知时已经入队过一次，这里直接执行，避免再排队一轮。
52      this.run();
53    };
```

| 行    | 逐行解释                                                       |
| ----- | -------------------------------------------------------------- |
| 43    | 依赖集合，由编译产物 `.deps.add()` 填充。                      |
| 49-53 | **关键**：signal 队列里存的是这个闭包，不是 `run()` 方法本身。 |
| 50    | 先标脏：设置自身 dirty 并通知 `slotTable`。                    |
| 52    | 直接调用 `run()`，不再二次入队。                               |

标脏逻辑：

```ts
62    protected markDirty(): void {
63      this.dirty = true;
64      // 额外把 slot 索引标记到表里，便于外层容器按脏位裁剪 flush 范围。
65      const slotTable = this.slotTable;
66
67      if (slotTable) {
68        for (let index = 0; index < this.slots.length; index += 1) {
69          slotTable.markDirty(this.slots[index]!.index);
70        }
71      }
72    }
```

| 行    | 逐行解释                                                           |
| ----- | ------------------------------------------------------------------ |
| 63    | updater 自身标脏。                                                 |
| 68-70 | 把它负责的所有 slot 在 `SlotTable` 里标脏，供宿主兜底 flush 使用。 |

### 13.2 run：计算与提交

```ts
79    run(): void {
80      // 统一执行“先算值、再提交”，子类只需覆写 compute/commit 的局部差异。
81      this.emitRunDebugEvent();
82
83      let nextValue: T;
84
85      if (!this.depsDiscovered) {
86        // 编译期依赖是主路径；这里补一层首轮兜底，覆盖 composable 返回的 signal、
87        // 动态路径等静态分析无法完整枚举的读取。只做一次，避免常态更新承担追踪成本。
88        const tracked = trackSignals(() => this.compute());
89        nextValue = tracked.value;
90        this.depsDiscovered = true;
91
92        if (tracked.deps.size > 0) {
93          this.mergeDiscoveredDeps(tracked.deps);
94        }
95      } else {
96        nextValue = this.compute();
97      }
98
99      if (this.hasCommitted && Object.is(this.previousValue, nextValue)) {
100       // slot 层本身也会做等值判断，但走到那里已经付出了求值与字符串转换成本。
101       this.dirty = false;
102       return;
103     }
104
105     this.hasCommitted = true;
106     this.previousValue = nextValue;
107     this.commit(nextValue);
108   }
```

| 行     | 逐行解释                                                     |
| ------ | ------------------------------------------------------------ |
| 85-94  | 首轮兜底：用 `trackSignals()` 动态发现一次依赖，只执行一次。 |
| 96     | 常态路径：直接 `compute()`。                                 |
| 99-103 | 第二层等值短路；避免把相同值传给 slot 造成字符串转换开销。   |
| 107    | 调用 `commit()` 写 DOM。                                     |

### 13.3 SimpleUpdater 的提交

```ts
216  export class SimpleUpdater<T = unknown> extends BaseUpdater<T> {
217    constructor(
218      private readonly evaluate: () => T,
219      slot: Slot<T>,
220      priority: JobPriority = 'normal',
221      scheduler: Scheduler = defaultScheduler,
222      slotTable?: SlotTable
223    ) {
224      super([slot], priority, scheduler, slotTable);
225    }
226
227    protected compute(): T {
228      return this.evaluate();
229    }
230
231    protected override commit(value: T): void {
232      // 单槽位路径直接写第一个 slot，是最常见的文本/属性更新场景。
233      this.writeSlot(this.slots[0], value);
234      super.commit(value);
235    }
236  }
```

| 行  | 逐行解释                                                                                        |
| --- | ----------------------------------------------------------------------------------------------- |
| 218 | `evaluate` 就是编译生成时的箭头函数，例如 `() => this.form.passwordVisible ? '隐藏' : '显示'`。 |
| 224 | 单 slot updater 传给基类的是 `[slot]` 数组。                                                    |
| 228 | compute 只是调用 evaluate。                                                                     |
| 233 | **写 DOM 的直接动作**：把值交给 slot。                                                          |
| 234 | 基类 `commit()` 清理 dirty 位。                                                                 |

`writeSlot()`：

```ts
194    protected writeSlot(slot: Slot, value: unknown): void {
195      if (isDevEnvironment() && hasDevtoolsSubscribers()) {
196        emitDevtoolsEvent('slot-write', {
197          updaterId: this.debugId,
198          slotType: slot.type,
199          slotIndex: slot.index,
200          node: slot.node,
201        });
202      }
203
204      slot.write(value);
205    }
```

| 行      | 逐行解释                                                |
| ------- | ------------------------------------------------------- |
| 195-202 | 开发态发出可观测事件，这是 `__lania.trace` 的来源之一。 |
| 204     | **最终调用 slot 的写入方法**。                          |

---

## 14. Slot：`dom/slots/core.ts` 的 `TextSlot.write()`

```ts
85  // TextSlot 是最轻量的 slot：只负责把值写进单个 Text 节点。
86  export class TextSlot implements Slot<unknown> {
87    readonly type = 'text';
88    readonly frequency = 'normal';
89    private previous: string;
```

```ts
118    write(value: unknown): void {
119      if (isNodeLike(value)) {
120        this.clearInjectedNodes();
121        const nextNodes = normalizeDynamicResult(value);
122        const parent = this.node.parentNode;
123        if (parent) {
124          let anchor: Node = this.node;
125          nextNodes.forEach((node) => {
126            parent.insertBefore(node, anchor.nextSibling);
127            anchor = node;
128          });
129        }
130        this.injectedNodes = nextNodes;
131        this.node.data = '';
132        this.previous = '';
133        return;
134      }
135
136      this.clearInjectedNodes();
137      const nextValue = value == null ? '' : String(value);
138      if (this.previous === nextValue) {
139        return;
140      }
141      this.node.data = nextValue;
142      this.previous = nextValue;
143    }
```

| 行      | 逐行解释                                                            |
| ------- | ------------------------------------------------------------------- |
| 119-134 | 如果值是 Node（JSX 片段等），走节点注入路径，在 anchor 后依次插入。 |
| 137     | 普通值转成字符串。                                                  |
| 138-140 | 第三层等值短路；和 updater 层、signal 层各自独立。                  |
| 141     | **链路终点**：写入真实 Text 节点的 `data`，DOM 更新完成。           |
| 142     | 缓存本次值，供下次比较。                                            |

---

## 15. 兜底链路：`ReactiveElement._flushUpdaters()`

这条线不是主更新路径，而是“编译期依赖漏分析”时的安全网。

```ts
459      this._scheduler.scheduleLifecycle(this._performUpdateJob, HIGH);
```

```ts
491      this._flushUpdaters();
```

```ts
608    protected _flushUpdaters(): void {
611      withContextHost(this, () => {
612        // 纯函数 updater 总是执行（组件级刷新点）
613        for (const updater of this._updaters) {
614          updater();
615        }
616
621        for (const updater of this._runtimeUpdaters) {
622          let shouldRun = updater.dirty;
623          const slots = updater.slots;
624
625          // 强制轮只补跑条件槽；普通绑定槽已经在 signal 通知时精确执行过。
626          if (!shouldRun && forceStructuralPass) {
627            for (let index = 0; index < slots.length; index += 1) {
628              if (slots[index].type === 'if') {
629                shouldRun = true;
```

| 行      | 逐行解释                                                                                          |
| ------- | ------------------------------------------------------------------------------------------------- |
| 459     | 属性变化等触发 `requestUpdate()` 后，把 `_performUpdateJob` 以 `HIGH` 优先级排入 lifecycle 队列。 |
| 491     | 组件更新周期中调用 `_flushUpdaters()`。                                                           |
| 613-615 | 纯函数 updater 每轮必跑。                                                                         |
| 621-629 | 运行时 updater 只在 dirty 或强制结构轮时执行。                                                    |
| 637-641 | 还会检查 `_slotTable.isDirty(slot.index)`，捕捉编译期漏分析的依赖。                               |
| 651     | `this._slotTable.clearDirty();` 收尾清空脏位。                                                    |

Scheduler 对 lifecycle 队列的处理：

```ts
222        if (this.lifecycleQueue.size > 0) {
223          // 生命周期队列整体快照后再执行，避免执行期间新增任务打乱当前轮次。
225          const lifecycleJobs = [...this.lifecycleQueue];
226          this.lifecycleQueue.clear();
227          this.pendingJobs -= lifecycleJobs.length;
228
229          for (const job of lifecycleJobs) {
230            job();
231          }
232        }
```

| 行      | 逐行解释                                                     |
| ------- | ------------------------------------------------------------ |
| 222-232 | lifecycle 队列在普通优先级队列之后执行，且同样先快照再执行。 |

---

# 第三部分：两条链的交汇点

| 建链期产物                                  | 生成代码                                                                    | 运行时 API                                      | 作用                       |
| ------------------------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------- | -------------------------- |
| `ComponentIR.renderPlan.staticHtml`         | `__LoginPage_staticTemplate`                                                | `mountStaticTemplate()`                         | 静态骨架与 slot 锚点       |
| `slotAllocation.slots[].slotIndex`          | `slot1`、`resolveTextSlotNode(mounted, 1, path)`                            | `SlotTable.register()`                          | 编译期索引 → 真实 DOM 节点 |
| `updaterGeneration.updaters[].dependencies` | `updateSlot1.deps.add(__laniaInternal.pathVersionSignal(this.form, [...]))` | `BaseUpdater.deps` → `signal.updaters.add(job)` | 编译期依赖边 → 运行期订阅  |
| `renderPlan.runtimeUpdaters`                | `new SimpleUpdater(...)`                                                    | `ReactiveElement._runtimeUpdaters`              | 计划 → 可执行更新器        |
| `dependencyAnalysis.storePathReads`         | `__laniaInternal.pathVersionSignal(this.form, ["status"])`                  | 对象状态路径版本号信号                          | 深层字段精确更新           |

---

# 第四部分：验证清单

## 1. 重新生成产物

```bash
node scripts/compile-preview.mjs playground/login/src/LoginPage.lania.tsx
```

生成的 `compile-preview-out/LoginPage.*` 可用来对照本文所有产物代码。

## 2. 打断点顺序

```text
signal.ts:692               set 后入队
scheduler.ts:218            job 真正执行
updaters.ts:50              markDirty
updaters.ts:107             commit 前
updaters.ts:233             写 slot
slots/core.ts:141           写 DOM
```

## 3. 控制台核对

```bash
npm run dev --workspace @lania-v/playground-login
```

```js
__lania.compile().LoginPage.ir.slotAllocation;
__lania.compile().LoginPage.ir.updaterGeneration;
__lania.snapshot();
console.table(__lania.snapshot().updaters);
__lania.trace.slice(-10);
```

`Updater.run.dependencyIds` 对应 signal 的 `debugId`；`slots` 里的 `index` 对应 `slotAllocation.slots[].slotIndex`。

---

# 第五部分：常见误区

1. **`signal.updaters` 里存的是 `job`，不是 `updater.run`。** job 内部先 `markDirty()` 再 `run()`，这是理解链路的关键。
2. **`_flushUpdaters()` 不是主路径。** 主路径是 signal 直接调度 updater job；`_flushUpdaters()` 是组件周期的兜底，且只看脏 slot。
3. **`slotIndex` 是唯一坐标。** 编译期分配、产物生成、SlotTable 注册、调试快照全部围绕它。
4. **等值判断有三层。** signal 的 `commit()`、updater 的 `run()`、slot 的 `write()` 各自短路，避免无意义成本向下一层传播。
5. **首屏不走调度器。** 生成代码里的 `applyInitialBindings()` 直接 `slot.write()`，后续更新才进入 signal → scheduler 链路。

---

# 第六部分：优化链路，逐行精讲

优化不是独立阶段，而是插在编译主管线里的两个点：

```ts
80    optimizeComponentTemplate(component);   // 依赖分析之前
...
133   optimizeComponentUpdaters(component);    // 第一次 updater 生成之后
134   component.updaterGeneration = generateComponentUpdaters(component);
```

| 行     | 逐行解释                                                                                                |
| ------ | ------------------------------------------------------------------------------------------------------- |
| `:80`  | 模板优化发生在 `analyzeComponentDependencies()`（`:82`）之前，所以依赖分析看到的是**优化后的表达式**。  |
| `:133` | updater 合并分析发生在第一次 `generateComponentUpdaters()`（`:131`）之后，因为它需要已有 updater 清单。 |
| `:134` | 合并后必须重新生成 updater，否则合并结果不会进入产物。                                                  |

优化链路总图：

```text
collectUsedSignalNames()
  → buildStaticSignalFoldMap()
  → optimizeTemplateNodes()
      → applyStaticSignalInlineToExpression()
      → applyComputedInlineToExpression()
      → tryEvaluateConstantExpression()
  → buildSlotPackingMap() → applySlotPacking()
  → rebuildRenderPlan()
  → 写回 component.template / component.renderPlan / optimizationPass
  → analyzeExpressionMerges()
  → optimizeComponentUpdaters() 写回 expressionMerges
  → 重新 generateComponentUpdaters()
```

## 16. 优化总入口：`transform/optimization/index.ts`

```ts
26  export const optimizeComponentTemplate = (component: ComponentIR): void => {
27    const optimization = component.optimizationPass;
28    const usedComputed = new Set<string>();
29    const initialUsedSignals = collectUsedSignalNames(component);
30    const staticSignals = buildStaticSignalFoldMap(component, initialUsedSignals);
31    const optimizedNodes = optimizeTemplateNodes(
32      component.template.roots,
33      component,
34      optimization,
35      usedComputed,
36      staticSignals
37    );
38    const slotPackingMap = buildSlotPackingMap(optimizedNodes);
39    const packedNodes = applySlotPacking(optimizedNodes, slotPackingMap);
40    const rebuiltRenderPlan = rebuildRenderPlan(packedNodes);
41
42    // computed 只有在完全内联且没有实例侧引用时才允许从类里删掉。
43    const retainedComputed = collectRetainedComputedNames(component);
```

| 行    | 逐行解释                                                                              |
| ----- | ------------------------------------------------------------------------------------- |
| 27    | 取出 `optimizationPass`，优化记录会写回这里，便于调试时看到做了哪些折叠。             |
| 28    | `usedComputed` 收集“被内联到模板里”的 computed 名字。                                 |
| 29    | 先保守估算哪些 signal 真的被使用，作为静态折叠的准入条件。                            |
| 30    | 构建可折叠 signal 表；只有未被写入的 `signal(<const>)` 才进去。                       |
| 31-37 | 递归优化模板节点，做静态 signal 内联、computed 内联、常量折叠。                       |
| 38-39 | 把稀疏 slot 编号压紧成连续索引，减少运行时表空洞。                                    |
| 40    | 用优化后的节点重建 `staticHtml` 与各类绑定表。                                        |
| 43    | 判断哪些 computed 仍必须保留为实例字段（被 effect / 生命周期 / 其它 computed 引用）。 |

写回 IR：

```ts
45    component.template.roots = packedNodes;
46    component.template.slotCount = rebuiltRenderPlan.slotCount;
47    component.renderPlan = {
48      staticHtml: rebuiltRenderPlan.staticHtml,
49      textBindings: rebuiltRenderPlan.textBindings,
...
58      runtimeUpdaters: component.renderPlan.runtimeUpdaters,
59      signalBindingMap: component.renderPlan.signalBindingMap,
60      storeBindingMap: component.renderPlan.storeBindingMap,
61    };
62    component.computed = component.computed.filter(
63      (computed) =>
64        !usedComputed.has(computed.name) || retainedComputed.has(computed.name)
65    );
```

| 行    | 逐行解释                                                                                         |
| ----- | ------------------------------------------------------------------------------------------------ |
| 45-46 | 用压缩后的节点树替换原模板，并更新 slot 数量。                                                   |
| 47-61 | 整体替换 `renderPlan`；注意 `:58-60` 保留 runtimeUpdaters 和两个 binding map，不被重建结果冲掉。 |
| 62-65 | 已内联且没有实例侧引用的 computed 从类字段里删掉。                                               |

signal 剪枝：

```ts
66    const usedSignals = collectUsedSignalNames(component);
67    optimization.staticSignalFolds = Object.entries(staticSignals).map(
68      ([signal, folded]) => ({
69        signal,
70        folded,
71      })
72    );
73    const prunedSignals = component.signals
74      .filter((signal) => !usedSignals.has(signal.name))
75      .map((signal) => signal.name)
76      .sort();
77    const runtimeUpdaterSignals = new Set(
78      component.renderPlan.runtimeUpdaters.flatMap(
79        (updater) => updater.dependencies
80      )
81    );
82    component.signals = component.signals.filter((signal) =>
83      usedSignals.has(signal.name)
84    );
```

| 行    | 逐行解释                                              |
| ----- | ----------------------------------------------------- |
| 66    | 用优化后的代码再统计一次实际使用的 signal。           |
| 67-72 | 把折叠记录写进 `optimizationPass.staticSignalFolds`。 |
| 73-76 | 算出未使用 signal 名单并排序，保证产物稳定。          |
| 77-81 | 收集 runtimeUpdaters 仍依赖的 signal，防止误删。      |
| 82-84 | 从类字段中移除未使用 signal。                         |

```ts
85    component.renderPlan.signalBindingMap = Object.fromEntries(
86      Object.entries(component.renderPlan.signalBindingMap).filter(
87        ([signalName]) => {
88          return (
89            !prunedSignals.includes(signalName) ||
90            runtimeUpdaterSignals.has(signalName)
91          );
92        }
93      )
94    );
95    optimization.inlinedComputed = [...usedComputed].sort();
96    optimization.prunedSignals = prunedSignals;
97    optimization.slotPackingMap = slotPackingMap;
98    optimization.staticDomHoisted = component.renderPlan.staticHtml.length > 0;
```

| 行    | 逐行解释                                                                                   |
| ----- | ------------------------------------------------------------------------------------------ |
| 85-94 | 同步清理 `signalBindingMap`：被剪掉但 runtimeUpdaters 仍需要的绑定保留。                   |
| 95-98 | 把优化结果全部写回 `optimizationPass`，这就是 `LoginPage.ir.json:1486-1506` 里看到的内容。 |

updater 合并入口：

```ts
101 export const optimizeComponentUpdaters = (component: ComponentIR): void => {
102   component.optimizationPass.expressionMerges =
103     analyzeExpressionMerges(component);
104 };
```

| 行      | 逐行解释                                                                                                     |
| ------- | ------------------------------------------------------------------------------------------------------------ |
| 102-103 | 只做一件事：分析哪些 slot 可以共享 updater，结果写回 `expressionMerges`。真正重生成由 pipeline `:134` 完成。 |

## 17. 使用面估算：`template.ts:100-134`

```ts
100  export const collectUsedSignalNames = (component: ComponentIR): Set<string> => {
101    const sources = [
102      ...collectTemplateExpressions(component.template.roots),
103      ...component.computed.map((computed) => computed.expression ?? ''),
104      ...component.effects.map((effect) => effect.body),
105      ...component.lifecycleCallbacks.flatMap((callback) => [
106        callback.body ?? '',
107        callback.params,
108      ]),
109      ...component.setupBindings.flatMap((binding) => [
110        binding.body ?? '',
111        binding.initializer ?? '',
112        binding.params,
113      ]),
114    ].filter((source): source is string => typeof source === 'string');
```

| 行      | 逐行解释                               |
| ------- | -------------------------------------- |
| 102     | 模板表达式。                           |
| 103-104 | computed 表达式与 effect 函数体。      |
| 105-108 | 生命周期回调体和参数。                 |
| 109-113 | setup 绑定体、初始化器、参数。         |
| 114     | 过滤掉非字符串，后面只按源码文本匹配。 |

```ts
117    component.signals.forEach((signal) => {
118      // 这里按常见访问模式做保守匹配：`this.foo`、`foo()`、`foo.set(...)`。
119      const patterns = [
120        new RegExp(`\\bthis\\.${signal.name}\\b`),
121        new RegExp(`\\b${signal.name}\\(`),
122        new RegExp(`\\b${signal.name}\\.set\\(`),
123      ];
124
125      if (
126        sources.some((source) => patterns.some((pattern) => pattern.test(source)))
127      ) {
128        // 这里宁可多算少量“可能用到”的 signal，也不冒险把真实依赖漏掉。
129        usedSignals.add(signal.name);
130      }
131    });
```

| 行      | 逐行解释                                              |
| ------- | ----------------------------------------------------- |
| 119-123 | 三种保守匹配模式：字段读取、函数调用、`.set()` 写入。 |
| 125-130 | 命中任一模式就认为“在用”；宁可多算也不漏删依赖。      |

## 18. 静态 signal 折叠：`expression.ts:342-390`

```ts
342  export const hasSignalWrite = (
343    component: ComponentIR,
344    signalName: string
345  ): boolean => {
346    // 只要发现可能写入 signal，就不能把它视为全程静态值。
347    const writePatterns = [
348      new RegExp(`\\bthis\\.${escapeRegExp(signalName)}\\.set\\(`),
349      new RegExp(`\\b${escapeRegExp(signalName)}\\.set\\(`),
350      new RegExp(`\\bthis\\.${escapeRegExp(signalName)}\\s*=`),
351    ];
352    const sources = [
353      ...component.effects.map((effect) => effect.body),
354      ...component.lifecycleCallbacks.map((callback) => callback.body ?? ''),
355      ...component.setupBindings.flatMap((binding) => [
356        binding.body ?? '',
357        binding.initializer ?? '',
358      ]),
359    ].filter((source): source is string => typeof source === 'string');
360
361    // 这里不追求完整数据流分析，只做“命中即保守放弃”的写入探测。
362    return sources.some((source) =>
363      writePatterns.some((pattern) => pattern.test(source))
364    );
365  };
```

| 行      | 逐行解释                                              |
| ------- | ----------------------------------------------------- |
| 347-351 | 写入探测：`.set()` 或字段赋值，命中即认为不是常量。   |
| 352-359 | 检查 effect、生命周期、setup 绑定三类可能写入的位置。 |
| 362-364 | 保守策略：只要可能写入就放弃折叠。                    |

```ts
367  export const buildStaticSignalFoldMap = (
368    component: ComponentIR,
369    usedSignals: ReadonlySet<string>
370  ): Record<string, string> => {
371    // 输出只包含“可静态提取、未被写入、且当前轮未显式占用”的 signal 常量。
372    return Object.fromEntries(
373      component.signals
374        .map((signal) => {
375          const folded = tryExtractStaticSignalValue(signal.initializer);
376
377          // 被显式使用、可能被写入或根本无法静态提取的 signal 都不进入折叠表。
378          if (
379            !folded ||
380            hasSignalWrite(component, signal.name) ||
381            usedSignals.has(signal.name)
382          ) {
383            return null;
384          }
385
386          return [signal.name, folded] as const;
387        })
388        .filter((entry): entry is readonly [string, string] => entry !== null)
389    );
390  };
```

| 行      | 逐行解释                                       |
| ------- | ---------------------------------------------- |
| 375     | 尝试从 `signal(<const>)` 提取常量字面量。      |
| 378-384 | 三个否决条件：提取失败、可能被写入、已被使用。 |
| 386     | 通过后才生成 `[signalName, foldedValue]`。     |

替换动作：

```ts
392  export const applyStaticSignalInlineToExpression = (
393    expression: string,
394    staticSignals: Record<string, string>,
395    optimization: OptimizationPassIR
396  ): string => {
397    // 常量 signal 折叠在表达式层做最后一轮替换，并把命中记录回 optimization IR。
398    let currentExpression = expression;
399
400    Object.entries(staticSignals).forEach(([signalName, foldedValue]) => {
401      const nextExpression = replaceSignalCalls(
402        currentExpression,
403        signalName,
404        foldedValue
405      );
406
407      if (nextExpression !== currentExpression) {
408        if (
409          !optimization.staticSignalFolds.some(
410            (record) =>
411              record.signal === signalName && record.folded === foldedValue
412          )
413        ) {
414          // 优化记录只保留唯一条目，便于调试时回看实际发生过哪些折叠。
415          optimization.staticSignalFolds.push({
416            signal: signalName,
417            folded: foldedValue,
418          });
419        }
420
421        currentExpression = nextExpression;
422      }
423    });
424
425    return currentExpression;
426  };
```

| 行      | 逐行解释                                   |
| ------- | ------------------------------------------ |
| 400-405 | 逐个静态 signal 做字符串替换。             |
| 407-419 | 只在真的发生替换时记录，且去重。           |
| 421     | 更新中间表达式，供下一个 signal 继续替换。 |

## 19. 模板递归优化：`template.ts:142-259`

```ts
142  export const optimizeTemplateNodes = (
143    nodes: TemplateIRNode[],
144    component: ComponentIR,
145    optimization: OptimizationPassIR,
146    usedComputed: Set<string>,
147    staticSignals: Record<string, string>,
148    insideBlockTemplate = false
149  ): TemplateIRNode[] => {
150    const optimizeChildren = (
151      children: TemplateIRNode[],
152      insideBlock = insideBlockTemplate
153    ) => {
154      return optimizeTemplateNodes(
155        children,
156        component,
157        optimization,
158        usedComputed,
159        staticSignals,
160        insideBlock
161      );
162    };
163
164    return nodes.map((node): TemplateIRNode => {
165      if (node.type === 'TextIR') {
166        return node;
167      }
```

| 行      | 逐行解释                                                                                      |
| ------- | --------------------------------------------------------------------------------------------- |
| 148     | `insideBlockTemplate` 标记当前是否在 block 内部；block 内 HTML 已固化，不能随意折叠出占位符。 |
| 150-162 | 递归优化子树的封装。                                                                          |
| 164     | 对每个节点按类型分派。                                                                        |
| 165-167 | 纯文本节点无需优化。                                                                          |

元素节点的动态属性与指令：

```ts
169      if (node.type === 'ElementIR') {
170        // 元素节点主要优化动态属性、指令表达式和其子节点。
171        return {
172          ...node,
173          dynamicAttributes: node.dynamicAttributes.map((attribute) => ({
174            ...attribute,
175            expression: applyComputedInlineToExpression(
176              applyStaticSignalInlineToExpression(
177                attribute.expression,
178                staticSignals,
179                optimization
180              ),
181              component,
182              usedComputed
183            ),
184          })),
```

| 行      | 逐行解释                                              |
| ------- | ----------------------------------------------------- |
| 176-180 | 先做静态 signal 内联。                                |
| 175-183 | 再做 computed 内联，结果写回 `attribute.expression`。 |
| 197     | 同递归优化 `children`（见完整源码）。                 |

表达式节点的常量折叠：

```ts
231      if (node.type === 'ExpressionIR') {
232        const folded = insideBlockTemplate
233          ? null
234          : tryEvaluateConstantExpression(inlinedExpression);
235
236        if (folded !== null) {
237          // 纯常量文本表达式可以直接退化成静态 TextIR，彻底消除运行时 slot。
238          optimization.constantFoldedExpressions.push({
239            original: node.expression,
240            folded,
241            path: node.path,
242          });
243
244          const textNode: TextIR = {
245            type: 'TextIR',
246            path: node.path,
247            value: folded,
248          };
249
250          return textNode;
251        }
```

| 行      | 逐行解释                                                        |
| ------- | --------------------------------------------------------------- |
| 232-234 | block 内部禁止折叠；其它表达式尝试常量求值。                    |
| 236-242 | 折叠成功先记录到 `optimizationPass.constantFoldedExpressions`。 |
| 244-250 | 把 `ExpressionIR` 降级为 `TextIR`，运行时不再生成该 slot。      |

## 20. Slot 压缩：`template.ts:349-459`

```ts
349  export const collectUsedSlotIndices = (
350    nodes: TemplateIRNode[],
351    used = new Set<number>()
352  ): Set<number> => {
353    nodes.forEach((node) => {
354      if (
355        node.type === 'ExpressionIR' ||
356        node.type === 'StaticComponentIR' ||
357        node.type === 'ListIR' ||
358        node.type === 'IfIR' ||
359        node.type === 'DynamicIR' ||
360        node.type === 'TeleportIR' ||
361        node.type === 'KeepAliveIR' ||
362        node.type === 'TransitionIR'
363      ) {
364        // 这些节点都自带主 slot，可直接纳入 packing 候选集。
365        used.add(node.slotIndex);
366
367        // 块（含 IfIR）内部的节点使用该块自己的局部坐标系，由块 payload 承载，
368        // 不参与根模板的 slot packing，否则会把内层编号压成外层序号造成冲突。
369        return;
```

| 行      | 逐行解释                                 |
| ------- | ---------------------------------------- |
| 354-365 | 收集根模板中真正占用 slot 的节点。       |
| 367-369 | 块内部是局部坐标系，不参与根级 packing。 |

```ts
386  export const buildSlotPackingMap = (
387    nodes: TemplateIRNode[]
388  ): Record<number, number> => {
389    // slot packing 会把稀疏 slot 索引压紧成连续区间，减少后续运行时表的空洞。
390    const used = [...collectUsedSlotIndices(nodes)].sort(
391      (left, right) => left - right
392    );
393
394    return Object.fromEntries(used.map((slotIndex, index) => [slotIndex, index]));
395  };
```

| 行      | 逐行解释                              |
| ------- | ------------------------------------- |
| 390-392 | 按数值升序遍历实际使用的 slot。       |
| 394     | 生成 `旧索引 → 新连续索引` 的映射表。 |

```ts
397  export const applySlotPacking = (
398    nodes: TemplateIRNode[],
399    slotPackingMap: Record<number, number>
400  ): TemplateIRNode[] => {
401    return nodes.map((node): TemplateIRNode => {
402      if (
403        node.type === 'ExpressionIR' ||
404        node.type === 'ListIR' ||
405        node.type === 'IfIR' ||
406        node.type === 'DynamicIR' ||
407        node.type === 'TeleportIR' ||
408        node.type === 'KeepAliveIR'
409      ) {
410        // 条件块分支内部使用独立的局部坐标系（path 从 0 开始、slot 独立编号），
411        // 不参与根模板的 packing 重映射，因此这里不再递归重映射其子树。
412        const remapped = {
413          ...node,
414          slotIndex: slotPackingMap[node.slotIndex] ?? node.slotIndex,
415        } as TemplateIRNode;
416
417        return remapped;
418      }
```

| 行      | 逐行解释                                                                   |
| ------- | -------------------------------------------------------------------------- |
| 412-415 | 只重映射节点自身的 `slotIndex`，不动块内部子树。                           |
| 432-453 | 元素节点上的 attribute / event / directive 的 `slotIndex` 也按映射表改写。 |

## 21. renderPlan 重建：`render-plan.ts:36-52, 231-258`

```ts
36    const renderNodes = (currentNodes: TemplateIRNode[]): string => {
37      return currentNodes
38        .map((node) => {
39          if (node.type === 'TextIR') {
40            // 纯文本可以直接并入静态 HTML，不需要生成 slot。
41            return node.value;
42          }
43
44          if (node.type === 'ExpressionIR') {
45            // 文本表达式改写成文本 slot 占位，运行时再把表达式结果写回对应位置。
46            textBindings.push({
47              slotIndex: node.slotIndex,
48              path: node.path,
49              expression: node.expression,
50            });
51            return `__LANIA_SLOT_${node.slotIndex}__`;
52          }
```

| 行    | 逐行解释                                                                  |
| ----- | ------------------------------------------------------------------------- |
| 39-42 | 静态文本直接拼进 HTML。                                                   |
| 44-51 | 表达式节点登记 `textBindings`，并在 HTML 里留下 `__LANIA_SLOT_n__` 占位。 |

```ts
230    // 先渲染骨架（同时收集顶层绑定），再补齐嵌套 block 的绑定。
231    const staticHtml = renderNodes(nodes);
232    // renderNodes 已经登记过顶层绑定，这里先同步一次已用 slot 集合。
233    [
234      ...textBindings,
235      ...componentBindings,
236      ...listBindings,
...
242      ...teleportBindings,
243    ].forEach((binding) => collectedSlotIndices.add(binding.slotIndex));
244    collectNestedBindings(nodes);
245
246    return {
247      staticHtml,
248      textBindings,
...
257      slotCount: Object.keys(buildSlotPackingMap(nodes)).length,
258    };
```

| 行      | 逐行解释                                                                |
| ------- | ----------------------------------------------------------------------- |
| 231     | 先生成静态骨架。                                                        |
| 233-243 | 同步已收集绑定占用的 slot，避免后续重复登记。                           |
| 244     | 补齐没有 block 包裹的根级绑定。                                         |
| 246-257 | 返回新的 renderPlan 核心字段，`slotCount` 来自 packing 后的映射表长度。 |

## 22. 表达式合并：`render-plan.ts:261-318`

```ts
261  export const analyzeExpressionMerges = (
262    component: ComponentIR
263  ): ExpressionMergeGroupIR[] => {
264    const groups = new Map<string, ExpressionMergeGroupIR>();
265
266    component.slotAllocation.slots.forEach((slot) => {
267      if (
268        slot.type === 'event' ||
269        slot.type === 'teleport' ||
270        slot.type === 'dynamic' ||
271        slot.type === 'transition' ||
272        slot.type === 'if'
273      ) {
274        // 这些 slot 语义更偏“结构块”或“副作用入口”，不适合参与简单表达式合并。
275        return;
276      }
277
278      const updater = component.updaterGeneration.updaters.find(
279        (candidate) =>
280          candidate.slotIndices.length === 1 &&
281          candidate.slotIndices[0] === slot.slotIndex &&
282          candidate.source === 'slot' &&
283          candidate.phase === 'update'
284      );
285
286      if (!updater) {
287        return;
288      }
```

| 行      | 逐行解释                                         |
| ------- | ------------------------------------------------ |
| 267-276 | 结构块与事件入口不参与简单表达式合并。           |
| 278-284 | 找到该 slot 对应的单 slot、update 阶段 updater。 |
| 286-288 | 找不到就跳过。                                   |

```ts
290      // 用“表达式源码 + 依赖集合”作为 key，表示这两个条件都相同时才可视为同一组更新逻辑。
291      const key = `${updater.expression}__${updater.dependencies.join(',')}`;
292      const existing = groups.get(key);
293
294      if (existing) {
295        // 已存在同构 updater 组时，只需要把新的 slotIndex 并入即可。
296        existing.slotIndices.push(slot.slotIndex);
297        return;
298      }
299
300      groups.set(key, {
301        updaterName: `updateMergedSlots_${slot.slotIndex}`,
302        expression: updater.expression,
303        dependencies: updater.dependencies,
304        slotIndices: [slot.slotIndex],
305      });
```

| 行      | 逐行解释                                                       |
| ------- | -------------------------------------------------------------- |
| 291     | **合并条件**：表达式源码与依赖集合都相同，才算同一组更新逻辑。 |
| 294-297 | 命中同组就把新 slot 索引加进去。                               |
| 300-305 | 否则创建新组。                                                 |

```ts
308    return (
309      [...groups.values()]
310        // 单个 slot 没有合并价值，只保留真正“一对多”的共享 updater 组。
311        .filter((group) => group.slotIndices.length > 1)
312        .map((group) => ({
313          ...group,
314          // 输出阶段会把 slot 顺序编码进 updaterName，先排序以保证命名稳定、可预测。
315          slotIndices: group.slotIndices.sort((left, right) => left - right),
316          updaterName: `updateMergedSlots_${group.slotIndices.sort((left, right) => left - right).join('_')}`,
317        }))
318    );
```

| 行      | 逐行解释                                         |
| ------- | ------------------------------------------------ |
| 311     | 只保留真正一对多的组。                           |
| 315-316 | slot 索引排序后编码进 updater 名，保证产物稳定。 |

**对照产物**：`compile-preview-out/LoginPage.ir.json:1486-1506` 的 `optimizationPass` 就是这条链写回的结果；当前样本里常量折叠和 signal 剪枝为空，说明这个组件没有可静态折叠的表达式。

---

# 第七部分：组件卸载链路，逐行精讲

卸载链路总图：

```text
DOM 移除 / 移动
  → 产物 LoginPage.disconnectedCallback()
      → __setup_statement_0?.()          停 watch
      → super.disconnectedCallback()
          → __fcOnCleanup()               清业务资源（timer 等）
          → _isConnectedFlag = false
          → _devAttributeObserver.disconnect()
          → _unbindTrackedSignals()
              → signal.updaters.delete(_requestUpdateJob)
              → updater.detach()
                  → signal.updaters.delete(job)
  → 重新连接时 connectedCallback() 反向重建订阅
```

注意：**正常卸载不会调用 `SlotTable.destroyAll()`**；DOM 节点由浏览器随宿主移除。`destroyAll()` 只在显式销毁场景或 HMR remount 的重置逻辑里出现。

## 23. 产物侧卸载：`LoginPage.classBody.ts:280-305`

```ts
280    connectedCallback(): void {
281      super.connectedCallback();
282      const __setup_statement_0Result = watch(this.status, (current, previous) => {
283        console.log('[login] status', previous, '->', current);
284      });
285      this.__setup_statement_0 = typeof __setup_statement_0Result === 'function' ? __setup_statement_0Result : undefined;
286    }
287
288    disconnectedCallback(): void {
289      try {
290        this.__setup_statement_0?.();
291        this.__setup_statement_0 = undefined;
292      } finally {
293        super.disconnectedCallback();
294      }
295    }
```

| 行      | 逐行解释                                                       |
| ------- | -------------------------------------------------------------- |
| 282-285 | 连接时建立 `watch`，并保存它返回的 stop 函数。                 |
| 288     | 产物覆写了 `disconnectedCallback()`，先处理 setup 产生的订阅。 |
| 290-291 | 调用 watch 的 stop 函数，并清空句柄，避免重复调用。            |
| 292-294 | `finally` 保证即使 stop 抛错，基类的卸载逻辑也一定执行。       |

业务资源清理：

```ts
301    protected __fcOnCleanup(): void {
302      if (this.submitTimer)
303        clearTimeout(this.submitTimer);
304      this.submitTimer = null;
305    }
```

| 行      | 逐行解释                                                      |
| ------- | ------------------------------------------------------------- |
| 301     | 编译产物把 `onCleanup()` 注册的逻辑收口到 `__fcOnCleanup()`。 |
| 302-304 | 清掉 timer 并置空，防止卸载后定时器继续写状态。               |

## 24. 基类卸载：`reactive-element.ts:380-391`

```ts
380    disconnectedCallback(): void {
381      this.__fcOnCleanup();
382      this._isConnectedFlag = false;
383      this._devAttributeObserver?.disconnect();
384      this._devAttributeObserver = undefined;
385      emitLifecycleDebugEvent({
386        type: 'disconnected',
387        component: this,
388        tagName: this.tagName.toLowerCase(),
389      });
390      this._unbindTrackedSignals();
391    }
```

| 行      | 逐行解释                                                           |
| ------- | ------------------------------------------------------------------ |
| 381     | 先调用产物提供的业务清理钩子。                                     |
| 382     | 断开标志置 false；`registerRuntimeUpdater()` 后续不再自动 attach。 |
| 383-384 | 开发态 attribute MutationObserver 断开。                           |
| 385-389 | 发出 debug 事件，可在 `__lania.trace` 中看到。                     |
| 390     | **核心清理**：解绑所有 signal/updater 订阅。                       |

## 25. 解绑订阅：`reactive-element.ts:697-717`

先看挂载时建立的对称关系：

```ts
697    private _bindTrackedSignals(): void {
698      // tracked signals：signal.set -> schedule update（组件级）
699      for (const signal of this._trackedSignals) {
700        signal.updaters.add(this._requestUpdateJob);
701      }
702
703      // runtime updater：内部通常会把 job 绑定到 deps 上
704      for (const updater of this._runtimeUpdaters) {
705        updater.attach();
706      }
707    }
```

| 行      | 逐行解释                                            |
| ------- | --------------------------------------------------- |
| 699-701 | 组件级 tracked signal 订阅 `_requestUpdateJob`。    |
| 704-706 | 所有 runtime updater 调用 `attach()` 建立精确订阅。 |

真正解绑：

```ts
709    private _unbindTrackedSignals(): void {
710      for (const signal of this._trackedSignals) {
711        signal.updaters.delete(this._requestUpdateJob);
712      }
713
714      for (const updater of this._runtimeUpdaters) {
715        updater.detach();
716      }
717    }
```

| 行      | 逐行解释                                                                                   |
| ------- | ------------------------------------------------------------------------------------------ |
| 710-712 | 从每个 tracked signal 的 `updaters` 集合里删除组件级 job，避免后台继续触发 requestUpdate。 |
| 714-716 | 逐个 updater 执行 `detach()`，删除精确订阅。                                               |

`BaseUpdater.detach()`：

```ts
167    detach(): void {
168      if (!this.attached) {
169        return;
170      }
171
172      this.attached = false;
173
174      for (const signal of this.deps) {
175        signal.updaters.delete(this.job);
176      }
177    }
```

| 行      | 逐行解释                                                                                         |
| ------- | ------------------------------------------------------------------------------------------------ |
| 168-170 | 未 attach 过则无需处理。                                                                         |
| 172     | 标志位复位，保证重新连接时 `attach()` 可以再次生效。                                             |
| 174-176 | **删除建链期写入的订阅**：`signal.updaters.delete(this.job)`，与 `attach()` 的 `:163` 完全对称。 |

## 26. Effect / composable 的清理：`signal.ts:819-855`

```ts
819  export const effect = (
820    effect: EffectCallback,
821    scheduler: Scheduler = defaultScheduler
822  ): WatchStopHandle => {
823    let deps = new Set<Signal<any>>();
824    let cleanup: (() => void) | undefined;
825
826    const runEffect = () => {
827      cleanup?.();
828      cleanup = undefined;
829      detachJobFromSignals(deps, triggerEffect);
830
831      const tracked = trackSignals(effect);
832      deps = tracked.deps;
833      attachJobToSignals(deps, triggerEffect);
834
835      if (typeof tracked.value === 'function') {
836        cleanup = tracked.value;
837      }
838    };
```

| 行      | 逐行解释                                             |
| ------- | ---------------------------------------------------- |
| 823-824 | effect 自己维护依赖集合与清理函数。                  |
| 827-829 | 每次重跑前先执行上一次的 cleanup，并从旧依赖上退订。 |
| 831-833 | 重新收集依赖并订阅。                                 |
| 835-837 | effect 返回的函数被当作下一次重跑前的清理函数。      |

```ts
844    runEffect();
845
846    const stop = () => {
847      cleanup?.();
848      cleanup = undefined;
849      detachJobFromSignals(deps, triggerEffect);
850      deps.clear();
851    };
852
853    onOwnerCleanup(stop);
854    return stop;
```

| 行      | 逐行解释                                                      |
| ------- | ------------------------------------------------------------- |
| 846-851 | stop 做三件事：执行 cleanup、退订、清空依赖。                 |
| 853     | 把 stop 注册到当前 owner，scope 销毁时统一调用。              |
| 854     | 调用方也可手动 stop，这就是产物里 `watch(...)` 返回值的用法。 |

owner 的清理树：

```ts
43  export const onOwnerCleanup = (cleanup: () => void): (() => void) => {
44    const owner = getOwner();
45
46    if (!owner) {
47      return cleanup;
48    }
49
50    if (owner.disposed) {
51      cleanup();
52      return cleanup;
53    }
54
55    owner.disposers.add(cleanup);
56
57    return () => {
58      owner.disposers.delete(cleanup);
59    };
60  };
```

| 行    | 逐行解释                                            |
| ----- | --------------------------------------------------- |
| 44-48 | 没有 owner 时把清理函数原样返回，由调用方自己管理。 |
| 50-53 | owner 已销毁时立刻执行清理，避免遗漏。              |
| 55    | 正常情况注册进 `owner.disposers`。                  |
| 57-59 | 返回取消注册函数。                                  |

```ts
62  export const createScope = <T>(run: (owner: Owner) => T): Scope<T> => {
63    const owner: Owner = {
64      parent: getOwner() ?? null,
65      disposers: new Set(),
66      disposed: false,
67    };
68
69    const value = runWithOwner(owner, () => run(owner));
70
71    const dispose = (): void => {
72      if (owner.disposed) {
73        return;
74      }
75
76      owner.disposed = true;
77
78      for (const cleanup of [...owner.disposers]) {
79        try {
80          cleanup();
81        } catch {
82          // 单个清理失败不应阻断其余清理。
83        }
84      }
85
86      owner.disposers.clear();
87    };
```

| 行    | 逐行解释                                                            |
| ----- | ------------------------------------------------------------------- |
| 63-67 | 新 scope 挂到父 owner 下，形成清理树。                              |
| 69    | 在 owner 上下文中执行创建逻辑，期间注册的 effect 自动归属该 scope。 |
| 76    | 标记已销毁，防止重复 dispose。                                      |
| 78-84 | 复制一份清理函数列表逐个执行；单个失败不影响其余。                  |
| 86    | 清空 disposers。                                                    |

## 27. 重新连接：订阅如何反向重建

```ts
209    connectedCallback(): void {
210      this._isConnectedFlag = true;
...
218      if (!this._isMounted) {
...
229        this._bindTrackedSignals();
230        this.__fcOnMount();
231        this._mountSurface();
232      }
233
234      this._autoTrackSignalsNotDrivenByRuntimeUpdaters();
235      this.requestUpdate();
236    }
```

| 行      | 逐行解释                                                           |
| ------- | ------------------------------------------------------------------ |
| 210     | 连接标志置回 true，后续 `registerRuntimeUpdater()` 会重新 attach。 |
| 229-231 | 首次连接时绑定信号、执行 mount 钩子、挂载渲染面。                  |
| 234     | 自动补挂未被 runtime updater 覆盖的 signal。                       |
| 235     | 请求一次更新，补跑必要 updater。                                   |

## 28. HMR remount：显式的“硬重置”

正常卸载不销毁 slot，但 HMR remount 会显式清空所有挂载期结构：

```ts
331      this._unbindTrackedSignals();
332      this._trackedSignals.clear();
333      this._slots = [];
334      this._updaters = [];
335      this._runtimeUpdaters = [];
336      this._slotTable = new SlotTable();
```

| 行      | 逐行解释                                                       |
| ------- | -------------------------------------------------------------- |
| 331     | 先解绑订阅。                                                   |
| 332-335 | 清空 tracked signals、slots、普通 updaters、runtime updaters。 |
| 336     | 换一个全新 `SlotTable`，旧 slot 引用整体丢弃。                 |

```ts
360      const root = this.renderRoot as Node & { replaceChildren?: () => void };
361      if (typeof root.replaceChildren === 'function') {
362        root.replaceChildren();
363      } else {
364        while (root.firstChild) {
365          root.removeChild(root.firstChild);
366        }
367      }
368
369      this._isMounted = false;
370      this._bindTrackedSignals();
371      this._mountSurface();
372      this._autoTrackSignalsNotDrivenByRuntimeUpdaters();
373      this.requestUpdate();
```

| 行      | 逐行解释                                     |
| ------- | -------------------------------------------- |
| 360-367 | 清空 renderRoot 下的真实 DOM。               |
| 369     | 回到未挂载状态。                             |
| 370-373 | 重新绑定、重新挂载、重新补挂、重新请求更新。 |

## 29. Slot 销毁能力在哪里

```ts
70    destroyAll(): void {
71      // 销毁顺序同样保持稳定，避免 teardown 过程因为遍历顺序不同而出现隐性差异。
72      for (const slot of [...this.slots.values()].sort(
73        (left, right) => left.index - right.index
74      )) {
75        slot.destroy();
76      }
77
78      this.slots.clear();
79      this.dirtyBits = 0n;
80    }
```

| 行    | 逐行解释                          |
| ----- | --------------------------------- |
| 72-75 | 按 slotIndex 升序销毁，顺序稳定。 |
| 78-79 | 清空映射与脏位。                  |

`TextSlot.destroy()`：

```ts
145    destroy(): void {
146      this.clearInjectedNodes();
147      if (this.previous === '') {
148        return;
149      }
150      this.node.data = '';
151      this.previous = '';
152    }
```

| 行      | 逐行解释                   |
| ------- | -------------------------- |
| 146     | 先清理注入的动态节点。     |
| 150-151 | 把文本内容清空并复位缓存。 |

这段能力主要由结构型 slot（如 `DynamicSlot`、`ComponentSlot`）在移除子树时调用；普通自定义元素断开连接时走的是第 24-25 节的订阅解绑链路。

---

# 第八部分：新增两条链的验证清单

## 优化链路断点

```text
optimization/index.ts:29     开始统计使用中的 signal
optimization/index.ts:31     模板递归优化入口
optimization/index.ts:38     slot packing
optimization/index.ts:40     renderPlan 重建
render-plan.ts:291            表达式合并 key
pipeline/index.ts:134         合并后重新生成 updater
```

产物对照：

```js
__lania.compile().LoginPage.ir.optimizationPass;
```

## 卸载链路断点

```text
LoginPage.classBody.ts:290   watch stop
reactive-element.ts:381      __fcOnCleanup
reactive-element.ts:390      _unbindTrackedSignals
reactive-element.ts:711      删除组件级 job
updaters.ts:175              删除 updater job
```

验证方式：在页面移除 `<login-page>` 后，检查对应 signal 的 `updaters` 集合大小是否归零；再次插入节点时，检查它是否重新增长。
