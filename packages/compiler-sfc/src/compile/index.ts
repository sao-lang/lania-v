/**
 * SFC 编译阶段的公共导出入口。
 *
 * 与 compiler-tsx 的 compile 门面同构：对外只暴露 SFC 分块与编译能力，
 * 隐藏内部文件拆分。管线本体来自 @lania-v/compiler-tsx，本包不做语义分叉。
 */
export * from './sfc';
