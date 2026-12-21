/**
 * `.lania` SFC 编译入口。
 *
 * 策略：**合成虚拟 `.lania.tsx` 源码后复用现有函数组件编译管线**，从而在构造上保证
 * SFC 产物与 TSX 路径零分叉（同一 Component IR / renderPlan / updater / slot 协议）。
 *
 * 合成规则：
 * - script（可多个，依序拼接）：定位 export default defineComponent 的组件函数体，
 *   把顶层 return 语句改写为 `const __sfcExports = X;`（显式契约保留在作用域内），
 *   再在函数体末尾插入 `return (<模板 JSX>);`。
 * - 无 script：合成最小骨架组件函数，直接返回模板 JSX。
 * - style（可多个，依序拼接成 CSS）：在合成源码末尾追加
 *   `ComponentName.styles = "<css>";` —— module-output 的
 *   `extractPreservedModuleStatements` 会保留引用了组件类名的模块级语句，
 *   运行时经 `StaticStyles` 注入 Shadow DOM。
 * - 产物 `program.sourceKind` / `ir.sourceKind` 统一标记为 `'sfc'`。
 */
import ts from 'typescript';

import type { CompilerPluginOptions } from '@lania-v/compiler-core';

import { compileFunctionComponentTsxModule } from './function-component';
import type { CompiledTsxModule } from './module-output';
import { chunkLaniaSfc, type LaniaSfcChunk } from '../parse/sfc/chunk';

export { chunkLaniaSfc };
export type { LaniaSfcChunk };

export interface CompiledSfcModule extends CompiledTsxModule {
  chunk: LaniaSfcChunk;
  /** 合并后的 CSS 文本（无 style 块时为空字符串）。 */
  css: string;
}

/** 收集组件函数体顶层 `return X;` 的改写编辑（`return ` → `const __sfcExports = `）。 */
const collectReturnRewrites = (
  sourceFile: ts.SourceFile,
  body: ts.Block
): Array<{ start: number; end: number; text: string }> => {
  const edits: Array<{ start: number; end: number; text: string }> = [];

  body.statements.forEach((statement) => {
    if (ts.isReturnStatement(statement) && statement.expression) {
      edits.push({
        start: statement.getStart(sourceFile),
        end: statement.expression.getStart(sourceFile),
        text: 'const __sfcExports = ',
      });
    }
  });

  return edits;
};

/**
 * 按位置降序应用编辑。
 *
 * 所有编辑位置都来自同一次 AST 解析（原始偏移），因此必须从后往前应用，
 * 否则前面的编辑改变长度后会让后面的锚点整体错位。
 */
const applyEditsDescending = (
  source: string,
  edits: Array<{ start: number; end: number; text: string }>
): string => {
  let result = source;
  const ordered = [...edits].sort((a, b) => b.start - a.start);
  ordered.forEach((edit) => {
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
  });
  return result;
};

interface ComponentFunctionInfo {
  /** 组件函数名。 */
  name: string;
  /** 组件函数体（块体）。 */
  body: ts.Block;
}

/** 在 script AST 中定位 export default defineComponent 的组件函数体。 */
const findComponentFunction = (
  scriptSourceFile: ts.SourceFile
): ComponentFunctionInfo | null => {
  let info: ComponentFunctionInfo | null = null;

  scriptSourceFile.statements.forEach((statement) => {
    if (!ts.isExportAssignment(statement)) {
      return;
    }

    let expression: ts.Expression = statement.expression;
    // 允许 `export default defineComponent(...)` 的直接调用形态。
    while (ts.isParenthesizedExpression(expression)) {
      expression = expression.expression;
    }
    if (!ts.isCallExpression(expression) || expression.arguments.length === 0) {
      return;
    }

    const firstArgument = expression.arguments[0]!;
    let fn: ts.Expression = firstArgument;
    while (ts.isParenthesizedExpression(fn)) {
      fn = fn.expression;
    }

    if (ts.isFunctionExpression(fn) || ts.isArrowFunction(fn)) {
      if (!fn.body || !ts.isBlock(fn.body)) {
        return;
      }
      const name = fn.name?.getText() ?? 'SfcComponent';
      info = {
        name,
        body: fn.body,
      };
    }
  });

  return info;
};

const pascalCaseFromFileName = (fileName: string): string => {
  const base = fileName.split('/').pop() ?? fileName;
  const stem = base
    .replace(/\.lania$/i, '')
    .replace(/[^A-Za-z0-9]+(.)/g, (_, c: string) => c.toUpperCase());
  const capped = stem.charAt(0).toUpperCase() + stem.slice(1);
  return /^[A-Za-z]/.test(capped) ? capped : `Sfc${capped}`;
};

export const compileSfcModule = (
  fileName: string,
  source: string,
  options: CompilerPluginOptions = {}
): CompiledSfcModule => {
  const chunk = chunkLaniaSfc(fileName, source);

  const scriptSource = chunk.scripts.map((block) => block.content).join('\n');
  const css = chunk.styles.map((block) => block.content).join('\n');

  let synthesized: string;
  let componentName: string;

  if (scriptSource.trim().length > 0) {
    const scriptFileName = `${fileName}.script.tsx`;
    const scriptSourceFile = ts.createSourceFile(
      scriptFileName,
      scriptSource,
      ts.ScriptTarget.ESNext,
      true,
      ts.ScriptKind.TSX
    );

    const info = findComponentFunction(scriptSourceFile);
    if (!info) {
      throw new Error(
        `${fileName}: script must export default a defineComponent call with a named block-body function.`
      );
    }

    componentName = info.name;

    // 全部编辑基于同一次 AST 解析的原始偏移，统一按位置降序应用：
    // 1) 顶层 `return X;` → `const __sfcExports = X;`（保留显式契约于作用域内）；
    // 2) 函数体末尾（闭合花括号前）插入模板 return。
    const templateReturn = `\n  return (\n${chunk.template}\n  );\n`;
    const edits = [
      ...collectReturnRewrites(scriptSourceFile, info.body),
      {
        start: info.body.getEnd() - 1,
        end: info.body.getEnd() - 1,
        text: templateReturn,
      },
    ];
    synthesized = applyEditsDescending(scriptSource, edits);
  } else {
    componentName = pascalCaseFromFileName(fileName);
    synthesized = [
      "import { defineComponent } from '@lania-v/runtime';",
      '',
      `export default defineComponent(function ${componentName}() {`,
      '  return (',
      chunk.template,
      '  );',
      '});',
    ].join('\n');
  }

  if (css.trim().length > 0) {
    synthesized += `\n${componentName}.styles = ${JSON.stringify(css)};\n`;
  }

  const compiled = compileFunctionComponentTsxModule(
    fileName,
    synthesized,
    options
  );

  // SFC 产物统一标记来源类型（program → ir.entry 链路）。
  compiled.compiled.program.sourceKind = 'sfc';
  compiled.compiled.ir.sourceKind = 'sfc';

  return {
    ...compiled,
    chunk,
    css,
  };
};
