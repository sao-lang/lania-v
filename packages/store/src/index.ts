/**
 * `@lania-v/store` 公共入口。
 *
 * - `createStore`：一份深层响应式状态，读 `store.value.x` 按路径精确订阅，写 `store.set(path, v)`；
 * - **middleware**：persist / withHistory / withDevtools 包装 store。
 */
export {
  createStore,
  isStore,
  type Store,
  type StorePathSegment,
  type StoreSetter,
  type StoreUpdater,
} from './store';
export { persist, withHistory, withDevtools } from './middleware';
export type {
  PersistOptions,
  HistoryOptions,
  HistoryControls,
  DevtoolsOptions,
  DevtoolsHooks,
  StorageLike,
} from './middleware';
