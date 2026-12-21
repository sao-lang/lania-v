/**
 * 函数组件 TSX 编译入口（薄 orchestrator）。
 *
 * 内核已下沉 compiler-core（component-compiler 命名空间）：本包只负责
 * 「TSX 源码 → 解析」这一前端职责，解析产物交给 core 的统一编排入口完成
 * 流水线、codegen 与模块输出。SFC 前端（compiler-sfc）复用同一内核。
 */
import {
  compileComponentModule,
  compileComponentModuleResult,
  compileComponentProgram,
  wrapLaniaCompileError,
  type CompiledComponentModuleResult,
  type CompiledComponentResult,
  type CompilerPluginOptions,
} from '@lania-v/compiler-core';
import { parseFunctionComponentTsx } from '../parse/function';

// 兼容别名：历史上编译结果以 Tsx 命名，存量集成层按旧名引用。
export type CompiledTsxFunctionComponent = CompiledComponentResult;

/** 解析函数组件 TSX，并生成渲染计划与类代码。 */
export const compileFunctionComponentTsx = (
  fileName: string,
  source: string,
  options: CompilerPluginOptions = {}
): CompiledComponentResult => {
  try {
    // TSX 前端职责边界：只把 TSX 源码解析成统一 Program/组件声明，
    // 流水线、codegen 与错误折叠全部由 compiler-core 内核完成。
    const parsed = parseFunctionComponentTsx(fileName, source);
    return compileComponentProgram({
      fileName,
      source,
      program: parsed.program,
      component: parsed.component,
      components: parsed.components,
      options,
    });
  } catch (error) {
    // 前端层（含解析阶段）的异常统一折叠成带源码位置的编译错误。
    throw wrapLaniaCompileError(fileName, source, error);
  }
};

/** 解析函数组件 TSX，并直接组装出供集成层消费的模块代码。 */
export const compileFunctionComponentTsxToModule = (
  fileName: string,
  source: string,
  options: CompilerPluginOptions = {}
): string => {
  const parsed = parseFunctionComponentTsx(fileName, source);
  try {
    return compileComponentModule({
      fileName,
      source,
      program: parsed.program,
      component: parsed.component,
      components: parsed.components,
      options,
    }).moduleCode;
  } catch (error) {
    throw wrapLaniaCompileError(fileName, source, error);
  }
};

/** 编译函数组件 TSX，并返回带 source map 的模块结果。 */
export const compileFunctionComponentTsxModule = (
  fileName: string,
  source: string,
  options: CompilerPluginOptions = {}
): CompiledComponentModuleResult => {
  const parsed = parseFunctionComponentTsx(fileName, source);
  try {
    return compileComponentModuleResult({
      fileName,
      source,
      program: parsed.program,
      component: parsed.component,
      components: parsed.components,
      options,
    });
  } catch (error) {
    throw wrapLaniaCompileError(fileName, source, error);
  }
};
