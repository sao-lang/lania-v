/**
 * Lania Vite 插件入口。
 *
 * 当前仓库只保留 `.lania.tsx` 编译主线。
 * 这个文件负责把 TSX 编译结果接入 Vite 的 transform / HMR 生命周期。
 *
 * 职责边界很窄：
 * - 命中过滤条件时，调用编译器把 `.lania.tsx` 转成普通模块代码；
 * - 再用 TypeScript 做最小转译，产出 Vite 可继续处理的 JS 与 sourcemap；
 * - 编译失败时把错误桥接成 Vite 习惯的 `id/message/frame/loc` 结构；
 * - 热更新时直接交还 moduleGraph 相关模块，不在插件层自行推断 HMR 传播范围。
 */
import type { CompilerPlugin } from '@lania-v/compiler-core';
import { compileFunctionComponentTsxModule } from '@lania-v/compiler-tsx';
import {
  LaniaTsxCompileError,
  rewriteModuleSignals,
} from '@lania-v/compiler-tsx';
import { compileSfcModule } from '@lania-v/compiler-sfc';
import { createFilter } from '@rollup/pluginutils';
import type { SourceMapInput } from 'rollup';
import ts from 'typescript';
import type { Plugin, ResolvedConfig } from 'vite';

interface LaniaTransformResult {
  code: string;
  map?: SourceMapInput;
}

export interface LaniaFcVitePluginOptions {
  compilerPlugins?: CompilerPlugin[];
  tsxInclude?: RegExp;
  tsxExclude?: RegExp;
  /** Emit serializable compiler-stage snapshots into transformed modules during `vite dev`. */
  debug?: boolean;
  /**
   * 开发态组件 HMR 产物。
   *
   * 默认在 `vite dev` 下开启；关闭后 setup 会保持字段初始化器形态，
   * HMR 仍能热替换模板与逻辑，但新增 setup 状态需要刷新页面。
   */
  hotReload?: boolean;
}

export type LaniaVitePluginOptions = LaniaFcVitePluginOptions;

const transpileModuleCode = (
  sourceFileName: string,
  moduleCode: string,
  jsx: ts.JsxEmit | undefined = undefined,
  transpileFileName: string = sourceFileName
): LaniaTransformResult => {
  // 这里先把编译器生成的模块代码交给 TS 做一次最小转译，
  // 统一产出 Vite 能消费的 JS 与 sourcemap。
  const transpiled = ts.transpileModule(moduleCode, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      jsx,
      jsxImportSource: '@lania-v/runtime',
      sourceMap: true,
      inlineSources: true,
      experimentalDecorators: true,
      useDefineForClassFields: false,
    },
    fileName: transpileFileName,
  });

  const map: SourceMapInput | undefined = transpiled.sourceMapText
    ? {
        ...JSON.parse(transpiled.sourceMapText),
        // sourcemap 最终指回原始源码文件名，方便 Vite 报错与调试直接落在用户文件上。
        sources: [sourceFileName],
        sourcesContent: [moduleCode],
      }
    : undefined;

  return {
    code: transpiled.outputText,
    map,
  };
};

const compileSfcToModule = (
  fileName: string,
  code: string,
  options: LaniaFcVitePluginOptions
): LaniaTransformResult => {
  const compiled = compileSfcModule(fileName, code, {
    plugins: options.compilerPlugins,
  });
  return transpileModuleCode(
    fileName,
    compiled.compiled.moduleCode,
    ts.JsxEmit.ReactJSX,
    // 转译文件名用虚拟 `.tsx` 后缀：ts.transpileModule 按文件名推断 ScriptKind，
    // `.lania` 会被当成纯 TS，moduleCode 里的 JSX 会被误解析成类型断言。
    `${fileName}.tsx`
  );
};

const compileFcModule = (
  fileName: string,
  code: string,
  options: LaniaFcVitePluginOptions,
  includeDebugTrace: boolean,
  hotReload: boolean
) => {
  const compiled = compileFunctionComponentTsxModule(fileName, code, {
    plugins: options.compilerPlugins,
    hotReload,
  });
  let moduleCode = compiled.compiled.moduleCode;

  if (includeDebugTrace) {
    // 用对象字面量而不是 JSON 字符串，控制台里才能逐层展开；这些对象是编译期快照，不会被运行时改写。
    const traceCode = [
      `const __laniaIr = ${JSON.stringify(compiled.compiled.ir)};`,
      `const __laniaComponent = ${JSON.stringify(compiled.compiled.componentAst)};`,
      `globalThis.__laniaCompile = Object.assign(globalThis.__laniaCompile ?? {}, {`,
      `  ${JSON.stringify(compiled.compiled.className)}: {`,
      `    fileName: ${JSON.stringify(fileName)},`,
      '    source: __laniaSource,',
      '    component: __laniaComponent,',
      '    ir: __laniaIr,',
      '    renderPlan: __laniaIr.renderPlan,',
      `    moduleCode: ${JSON.stringify(moduleCode)},`,
      '  },',
      '});',
      `console.groupCollapsed(${JSON.stringify(`[lania-v] compile: ${compiled.compiled.className}`)});`,
      `console.log('TSX / FC', { fileName: ${JSON.stringify(fileName)}, source: __laniaSource, component: __laniaComponent });`,
      `console.log('Component IR', __laniaIr);`,
      `console.log('renderPlan', __laniaIr.renderPlan);`,
      `console.log('Generated module', ${JSON.stringify(moduleCode)});`,
      'console.groupEnd();',
    ].join('\n');
    const sourceLiteral = `const __laniaSource = ${JSON.stringify(code)};\n`;
    moduleCode = `${moduleCode}\n${sourceLiteral}${traceCode}\n`;
  }

  return transpileModuleCode(fileName, moduleCode, ts.JsxEmit.ReactJSX);
};

/**
 * dev 模块尾部注入的 HMR 协议：
 * - 安装组件热替换桥（重注册同名标签时走原型替换而不是告警丢弃）；
 * - 让模块自我接受，避免整页 reload，从而保留组件实例状态。
 */
const HMR_IMPORT =
  "import { installComponentHmr as __laniaInstallComponentHmr } from '@lania-v/runtime';";
const HMR_FOOTER = [
  'if (import.meta.hot) {',
  '  __laniaInstallComponentHmr();',
  '  import.meta.hot.accept();',
  '}',
].join('\n');

const toViteCompileError = (fileName: string, error: LaniaTsxCompileError) => {
  return {
    id: fileName,
    message: error.message,
    frame: error.frame,
    loc: {
      file: error.fileName,
      line: error.line,
      column: error.column,
    },
  };
};

const createLaniaCompilerPlugin = ({
  name,
  include,
  exclude,
  compile,
  onConfigResolved,
}: {
  name: string;
  include: RegExp;
  exclude?: RegExp;
  compile: (fileName: string, code: string) => LaniaTransformResult;
  onConfigResolved?: (config: ResolvedConfig) => void;
}): Plugin => {
  const filter = createFilter(include, exclude);

  return {
    name,
    enforce: 'pre',
    configResolved(config) {
      onConfigResolved?.(config);
    },
    // 必须在其他常规 TS/JSX 插件之前运行，先把 `.lania.tsx` 改写成普通模块代码。
    transform(code, id) {
      const fileName = id.split('?', 1)[0] ?? id;
      if (!filter(fileName)) {
        return null;
      }

      try {
        return compile(fileName, code);
      } catch (error) {
        if (error instanceof LaniaTsxCompileError) {
          const viteError = toViteCompileError(fileName, error);

          if (typeof this.error === 'function') {
            this.error(viteError);
          }

          throw Object.assign(new Error(error.message), viteError);
        }

        throw error;
      }
    },
    handleHotUpdate(ctx) {
      if (!filter(ctx.file)) {
        return;
      }

      // 直接返回关联模块集合，交给 Vite 现有 moduleGraph 决定受影响的 HMR 边界。
      return [...(ctx.server.moduleGraph.getModulesByFile(ctx.file) ?? [])];
    },
  };
};

export const laniaFcVitePlugin = (
  options: LaniaFcVitePluginOptions = {}
): Plugin => {
  let isDevServer = false;

  return createLaniaCompilerPlugin({
    name: 'lania-fc-vite-plugin',
    include: options.tsxInclude ?? /\.lania(\.(ts|tsx))?$/,
    exclude: options.tsxExclude,
    compile: (fileName, code) => {
      // `.lania.ts` 只做模块级 signal 裸读写改写，不进入组件编译流水线。
      if (fileName.endsWith('.lania.ts')) {
        const rewritten = rewriteModuleSignals(code, fileName);
        return transpileModuleCode(fileName, rewritten);
      }

      // `.lania`（无后缀）走 SFC 布局模式：script/style 块 + 顶层 JSX 模板。
      if (fileName.endsWith('.lania')) {
        return compileSfcToModule(fileName, code, options);
      }

      const result = compileFcModule(
        fileName,
        code,
        options,
        options.debug === true && isDevServer,
        isDevServer && options.hotReload !== false
      );

      if (!isDevServer) {
        return result;
      }

      // 追加行不会移动已有代码，sourcemap 仍然对齐到原始行号。
      return {
        ...result,
        code: `${result.code}\n${HMR_IMPORT}\n${HMR_FOOTER}\n`,
      };
    },
    onConfigResolved(config) {
      isDevServer = config.command === 'serve';
    },
  });
};

// 为旧调用点保留同名入口，但行为已收敛为 TSX-only。
export const laniaVitePlugin = (
  options: LaniaVitePluginOptions = {}
): Plugin => {
  return laniaFcVitePlugin(options);
};
