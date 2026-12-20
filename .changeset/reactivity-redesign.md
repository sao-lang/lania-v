---
'@lania-v/runtime': minor
'@lania-v/compiler-core': minor
'@lania-v/compiler-tsx': minor
---

响应式 API 重命名与对象状态 API 对象化（破坏性变更，随 0.1.0 发布）。

- 重命名：`createSignal` → `signal`、`createMemo` → `computed`、`createEffect` → `effect`；
  旧名已移除，不再导出。
- `createReactive` → `reactive`：Vue 风格可写代理，只支持 `state.user.name = 'Grace'`
  裸读写（`state.value.x` 只读视图与 `state.set(path, value)` 已移除，不再提供兼容层）；
  原始值初始值退化为 ref 式 `.value` 句柄；新增 `toRaw` / `snapshot` / `hydrate`。
- `computed` 增加 dirty 标记与缓存：首次读取才求值（懒），依赖未变时命中缓存，
  结果不变时不向下游传播。
- `ReactiveElement` 移除组件级 signal 驱动路径（`_forceRuntimeUpdaterFlush` / signal →
  `requestUpdate`），更新只由 `signal → updater job` 驱动；`scheduleEffect` 不再接收
  priority 参数，flush 顺序固定为 `signal → lifecycle → effect`。

迁移：

```diff
-import { createSignal, createMemo, createEffect } from '@lania-v/runtime/reactivity';
+import { signal, computed, effect } from '@lania-v/runtime/reactivity';

-const count = createSignal(0);
-const doubled = createMemo(() => count.value * 2);
+const count = signal(0);
+const doubled = computed(() => count.value * 2);
```

```diff
-import { createReactive } from '@lania-v/runtime/internal';
-const state = createReactive({ user: { name: 'Ada' } });
-state.set('user.name', 'Grace');
+import { reactive } from '@lania-v/runtime/internal';
+const state = reactive({ user: { name: 'Ada' } });
+state.user.name = 'Grace';
```
