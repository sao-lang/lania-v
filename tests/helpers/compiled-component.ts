/** 把 `.lania.tsx` 编译产物在 Node/jsdom 测试里加载成可运行的组件构造器。 */
import ts from 'typescript';

import * as runtime from '@lania-v/runtime';
import * as reactivityNs from '@lania-v/runtime/reactivity';
import * as advanced from '@lania-v/runtime/advanced';
import * as runtimeInternalNs from '@lania-v/runtime/internal';
import * as store from '@lania-v/store';
import * as jsxRuntimeNs from '../../packages/runtime/src/entry/jsx-runtime';
import { compileFunctionComponentTsxToModule } from '@lania-v/compiler-tsx';

const requireForCompiledModule = (id: string): unknown => {
  if (id === '@lania-v/runtime') return runtime;
  if (id === '@lania-v/runtime/reactivity') return reactivityNs;
  if (id === '@lania-v/runtime/advanced') return advanced;
  if (id === '@lania-v/runtime/internal') return runtimeInternalNs;
  if (id === '@lania-v/runtime/jsx-runtime') return jsxRuntimeNs;
  if (id === '@lania-v/store') return store;
  throw new Error(`Unexpected import in compiled fixture: ${id}`);
};

export const loadCompiledComponent = (
  fileName: string,
  source: string
): any => {
  const moduleCode = compileFunctionComponentTsxToModule(fileName, source);
  const commonjs = ts.transpileModule(moduleCode, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      jsxImportSource: '@lania-v/runtime',
      esModuleInterop: true,
      useDefineForClassFields: false,
    },
  }).outputText;
  const exportsObject: Record<string, unknown> = {};
  const moduleObject = { exports: exportsObject };

  new Function('exports', 'require', 'module', commonjs)(
    exportsObject,
    requireForCompiledModule,
    moduleObject
  );

  return moduleObject.exports.default;
};
