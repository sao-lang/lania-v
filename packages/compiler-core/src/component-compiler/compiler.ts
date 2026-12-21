/**
 * 组件编译内核：编排「已解析组件声明 → 流水线 → codegen」。
 *
 * 这里是 compiler-core 的统一编译编排入口，与具体前端语法（TSX / SFC）无关：
 * 各前端包（compiler-tsx / compiler-sfc）只负责把源码解析成
 * `ComponentCompilerInput` 形态，然后调用本模块完成编译与模块输出。
 *
 * 分层纪律：本模块不允许反向依赖任何前端包（compiler-tsx / compiler-sfc）。
 */
import { generateClassComponentCode } from '../codegen';
import { runComponentCompilerPipeline } from '../pipeline';
import type {
  CompiledComponentModule,
  CompiledComponentModuleResult,
  CompiledComponentResult,
  ComponentCompilerInput,
} from './types';
import { createComponentModuleMap, emitComponentModule } from './module-output';
import { LaniaCompileError, wrapLaniaCompileError } from './errors';

/** 运行流水线与 codegen，产出编译结果（IR、渲染计划、类代码、SSR 代码）。 */
export const compileComponentProgram = (
  input: ComponentCompilerInput
): CompiledComponentResult => {
  const { fileName, source, program, component, components, options } = input;

  try {
    const pipeline = runComponentCompilerPipeline(program, options);

    if (pipeline.components.length === 0) {
      throw new Error(
        'Compiler pipeline did not produce a component artifact.'
      );
    }

    // 一个文件可以声明多个组件，每个组件都会落成独立的类产物。
    // 开发态把 setup 输出成可重跑的方法，HMR 换实现时才能重建 setup 状态。
    const componentClasses = pipeline.components.map((artifact) => ({
      className: artifact.component.name,
      classCode: generateClassComponentCode(artifact.component, {
        hotReload: options.hotReload === true,
      }),
    }));
    const entryIndex = components.findIndex(
      (entry) => entry.name === component.name
    );
    const entryArtifact =
      pipeline.components[entryIndex] ?? pipeline.components[0]!;
    const entryClass = componentClasses[entryIndex] ?? componentClasses[0]!;

    return {
      className: component.name,
      classNames: componentClasses.map((entry) => entry.className),
      program,
      componentAst: component,
      ir: entryArtifact.component,
      staticHtml: entryArtifact.component.renderPlan.staticHtml,
      textBindings: entryArtifact.component.renderPlan.textBindings,
      renderCode: entryArtifact.renderCode,
      classCode: entryClass.classCode,
      componentClasses,
      ssrCode: entryClass.classCode.ssrCode,
    };
  } catch (error) {
    // 内核层只保留统一错误模型，避免集成层处理多种裸异常。
    if (error instanceof LaniaCompileError) {
      throw error;
    }

    throw wrapLaniaCompileError(fileName, source, error);
  }
};

/** 把编译结果组装成供集成层消费的模块（含 preamble 与包装外壳）。 */
export const compileComponentModule = (
  input: ComponentCompilerInput
): CompiledComponentModule => {
  const compiled = compileComponentProgram(input);
  return emitComponentModule(input.fileName, input.source, compiled);
};

/** 在编译结果之上补齐 sourcemap，产出带 map 的模块结果。 */
export const compileComponentModuleResult = (
  input: ComponentCompilerInput
): CompiledComponentModuleResult => {
  const compiled = compileComponentModule(input);
  return {
    code: compiled.moduleCode,
    map: createComponentModuleMap(
      input.fileName,
      input.source,
      compiled.moduleCode
    ),
    compiled,
  };
};
