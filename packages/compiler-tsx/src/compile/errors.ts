/**
 * TSX 编译阶段错误封装（内核已下沉 compiler-core，这里保留兼容导出）。
 *
 * 实现唯一真相源在 @lania-v/compiler-core 的 component-compiler 命名空间；
 * 本文件只做「Tsx 命名 → 通用命名」的兼容别名，供存量调用方平滑使用。
 */
export {
  LaniaCompileError,
  createLaniaCompileError,
  wrapLaniaCompileError,
  // 兼容别名：历史上错误类型以 Tsx 命名，存量集成层按旧名引用。
  LaniaCompileError as LaniaTsxCompileError,
  createLaniaCompileError as createLaniaTsxCompileError,
  wrapLaniaCompileError as wrapLaniaTsxCompileError,
} from '@lania-v/compiler-core';
