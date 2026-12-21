/**
 * 组件编译内核的类型契约。
 *
 * 这些类型描述「已解析组件 → 编译产物」的数据形状，与具体前端语法
 * （TSX / SFC）无关；各前端包只负责把源码解析成这里的输入形态。
 */

import type { CompilerProgram, ComponentDeclaration } from '../ast';
import type { ComponentIR } from '../ir/component';
import type {
  ClassComponentCodegenResult,
  RenderCodegenResult,
} from '../codegen';
import type { RenderTextBindingPlan } from '../codegen/render/types';
import type { CompilerPluginOptions } from '../pipeline';

/** 透传给 compiler-core 流水线与 codegen 的选项。 */
export type ComponentCompilerOptions = CompilerPluginOptions;

/** 组件编译的文本绑定计划（沿用 renderPlan 的绑定形状）。 */
export type ComponentTextBindingPlan = RenderTextBindingPlan;

/** 单次组件编译的完整产物（IR、渲染计划、类代码、SSR 代码）。 */
export interface CompiledComponentResult {
  /** 编译入口组件的类名（`export default` 指向的组件）。 */
  className: string;
  /** 文件里所有组件类名，按源码顺序。 */
  classNames: string[];
  program: CompilerProgram;
  componentAst: ComponentDeclaration;
  /** 入口组件的 IR。 */
  ir: ComponentIR;
  staticHtml: string;
  textBindings: ComponentTextBindingPlan[];
  renderCode: RenderCodegenResult;
  ssrCode: ClassComponentCodegenResult['ssrCode'];
  classCode: ClassComponentCodegenResult;
  /** 每个组件各自的类代码产物。 */
  componentClasses: Array<{
    className: string;
    classCode: ClassComponentCodegenResult;
  }>;
}

/** 组件编译产物 + 模块包装结果（preamble / moduleCode）。 */
export interface CompiledComponentModule extends CompiledComponentResult {
  // preambleCode 只保留用户业务 import，和运行时前导分层输出。
  preambleCode: string;
  moduleCode: string;
}

/** 带 Sourcemap 的模块编译结果，供集成层（Vite 插件等）消费。 */
export interface CompiledComponentModuleResult {
  code: string;
  map: unknown;
  compiled: CompiledComponentModule;
}

/** 编译内核的统一输入：由各前端包解析后传入。 */
export interface ComponentCompilerInput {
  fileName: string;
  source: string;
  program: CompilerProgram;
  /** 入口组件声明。 */
  component: ComponentDeclaration;
  /** 文件内全部组件声明（多组件文件按源码顺序）。 */
  components: ComponentDeclaration[];
  options: ComponentCompilerOptions;
}
