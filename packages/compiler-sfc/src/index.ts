/**
 * `@lania-v/compiler-sfc` 包的总入口。
 *
 * SFC 布局模式（`.lania` 单文件）的编译入口：
 * 1. `chunkLaniaSfc` 把单文件分块为 `<script>` / `<style>` 块与顶层 JSX 模板；
 * 2. `compileSfcModule` 合成虚拟 `.lania.tsx` 后复用 `@lania-v/compiler-tsx`
 *    的函数组件编译管线，保证 SFC 产物与 TSX 路径汇合同一 IR 管线、零分叉。
 *
 * 分层边界：本包只做 parser 前端与源码合成，不持有任何独立编译语义；
 * Component IR / renderPlan / updater / slot 协议全部来自 compiler-core 与 compiler-tsx。
 */
export * from './compile';
