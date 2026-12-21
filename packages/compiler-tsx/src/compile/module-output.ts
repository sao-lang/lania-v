/**
 * TSX 编译模块输出（内核已下沉 compiler-core，这里保留兼容导出）。
 *
 * 实现唯一真相源在 @lania-v/compiler-core 的 component-compiler 命名空间；
 * 本文件只保留历史命名的兼容别名，供存量调用方平滑使用。
 */
export {
  emitComponentModule,
  createComponentModuleMap,
  // 兼容别名：历史上模块输出以 Tsx 命名，存量集成层按旧名引用。
  emitComponentModule as emitFunctionComponentTsxModule,
  createComponentModuleMap as createCompiledTsxModuleMap,
  type CompiledComponentModule as CompiledTsxFunctionComponentModule,
  type CompiledComponentModuleResult as CompiledTsxModule,
} from '@lania-v/compiler-core';
