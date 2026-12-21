/**
 * `.lania` SFC 分块解析器。
 *
 * 规则（与 Astro 同类布局）：
 * - 只有深度 0 的行首 `<script ...>` / `<style ...>` 开启块，对应行首 `</script>` / `</style>` 关闭；
 * - 同类块允许多个，依序拼接（script 合并为源码、style 合并为 CSS）；
 * - 提取后剩余的顶层内容即模板，必须是单个 JSX 根元素（校验交给 compile 阶段的 TS 解析）；
 * - `lang` 等块属性原样保留在 attrs 上（本期只消费纯 CSS，lang 由调用方决定忽略策略）。
 *
 * 分块错误（缺模板 / 未知块标签 / 块未闭合）带原始行号，便于在 `.lania` 源文件中定位。
 */
import ts from 'typescript';

export interface SfcBlockAttrs {
  [key: string]: string;
}

export interface SfcScriptBlock {
  type: 'script';
  content: string;
  attrs: SfcBlockAttrs;
  /** 块内容在原文件中的起始行（1 起始）。 */
  startLine: number;
}

export interface SfcStyleBlock {
  type: 'style';
  content: string;
  attrs: SfcBlockAttrs;
  startLine: number;
}

export interface LaniaSfcChunk {
  scripts: SfcScriptBlock[];
  styles: SfcStyleBlock[];
  /** 顶层剩余内容（原样保留换行，不含块内容）。 */
  template: string;
  /** 模板第一行在原文件中的行号（1 起始）。 */
  templateStartLine: number;
}

const BLOCK_OPEN_RE = /^(\s*)<(script|style)((?:\s[^>]*)?)>/;
const BLOCK_CLOSE_RE = /^(\s*)<\/(script|style)\s*>/;

const parseAttrs = (raw: string | undefined): SfcBlockAttrs => {
  const attrs: SfcBlockAttrs = {};
  if (!raw) {
    return attrs;
  }

  const attrRe =
    /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let match = attrRe.exec(raw);
  while (match) {
    const name = match[1]!;
    attrs[name] = match[2] ?? match[3] ?? match[4] ?? '';
    match = attrRe.exec(raw);
  }
  return attrs;
};

export const chunkLaniaSfc = (
  fileName: string,
  source: string
): LaniaSfcChunk => {
  const lines = source.split('\n');
  const scripts: SfcScriptBlock[] = [];
  const styles: SfcStyleBlock[] = [];
  const templateLines: string[] = [];
  /** templateLines[i] 对应的原始文件行号（1 起始），保证块之后仍可定位。 */
  const templateLineNumbers: number[] = [];

  // 活跃块：null 表示当前不在任何块内。用状态盒承载，避免 TS 把
  // 闭包内的赋值窄化成 never。
  const state: {
    active: {
      type: 'script' | 'style';
      tag: string;
      attrs: SfcBlockAttrs;
      startLine: number;
      contentLines: string[];
    } | null;
  } = { active: null };
  // 模板是否已经出现非空内容（用于未知块标签判定）。
  let templateHasContent = false;
  // 首个非空模板行号。
  let templateStartLine = 0;

  const flushTemplateLine = (line: string, lineNo: number): void => {
    if (
      !templateHasContent &&
      line.trim().length > 0 &&
      templateStartLine === 0
    ) {
      templateStartLine = lineNo;
    }
    if (line.trim().length > 0) {
      templateHasContent = true;
    }
    templateLines.push(line);
    templateLineNumbers.push(lineNo);
  };

  lines.forEach((line, index) => {
    const lineNo = index + 1;

    if (state.active) {
      const closeMatch = BLOCK_CLOSE_RE.exec(line);
      if (closeMatch && closeMatch[2] === state.active!.tag) {
        state.active!.contentLines.push(line.replace(closeMatch[0], ''));
        const content = state.active!.contentLines.join('\n');
        const block = {
          type: state.active!.type as 'script',
          content,
          attrs: state.active!.attrs,
          startLine: state.active!.startLine,
        };
        if (state.active!.type === 'script') {
          scripts.push(block);
        } else {
          styles.push({ ...block, type: 'style' as const });
        }
        state.active = null;
        return;
      }

      state.active.contentLines.push(line);
      return;
    }

    const openMatch = BLOCK_OPEN_RE.exec(line);
    if (openMatch) {
      const tag = openMatch[2]! as 'script' | 'style';
      state.active = {
        type: tag,
        tag,
        attrs: parseAttrs(openMatch[3]),
        startLine: lineNo,
        contentLines: [line.slice(openMatch[0].length)],
      };
      return;
    }

    // 非 script/style 的行首标签（如 `<section ...>`、`<custom>`）都是模板内容的开头，
    // 不在分块层拦截；「未知块标签」与多根模板统一交给 compile 阶段的
    // 模板根校验报错（错误消息会列出根标签名并带原始行号）。
    flushTemplateLine(line, lineNo);
  });

  if (state.active) {
    const { startLine, tag } = state.active;
    throw new Error(
      `${fileName}: line ${startLine} — <${tag}> block is not closed.`
    );
  }

  if (templateStartLine === 0) {
    throw new Error(
      `${fileName}: line ${lines.length} — missing template: a .lania file must contain top-level JSX template content.`
    );
  }

  // 未知块标签 / 多根模板校验：模板必须是单个 JSX 根元素。
  // 注意：相邻根元素（`<p>a</p> < <p>b</p>`）会被 TS 解析成 JSX 操作数的
  // BinaryExpression 链，因此根收集需要递归展开二元比较。
  const templateContent = templateLines.join('\n');
  const templateSourceFile = ts.createSourceFile(
    `${fileName}.template.tsx`,
    templateContent,
    ts.ScriptTarget.ESNext,
    true,
    ts.ScriptKind.TSX
  );

  const jsxRoots: Array<{ tag: string; node: ts.Node }> = [];

  const collectJsxRoots = (expression: ts.Expression): void => {
    if (ts.isJsxElement(expression) || ts.isJsxSelfClosingElement(expression)) {
      const tagName = ts.isJsxSelfClosingElement(expression)
        ? expression.tagName.getText(templateSourceFile)
        : expression.openingElement.tagName.getText(templateSourceFile);
      jsxRoots.push({ tag: tagName, node: expression });
      return;
    }
    if (ts.isJsxFragment(expression)) {
      jsxRoots.push({ tag: '#fragment', node: expression });
      return;
    }
    if (ts.isParenthesizedExpression(expression)) {
      collectJsxRoots(expression.expression);
      return;
    }
    // 相邻根元素被 TS 解析为 `<p>a</p> < <p>b</p>` 的二元比较链。
    if (ts.isBinaryExpression(expression)) {
      collectJsxRoots(expression.left);
      collectJsxRoots(expression.right);
    }
  };

  templateSourceFile.statements.forEach((statement) => {
    if (ts.isExpressionStatement(statement)) {
      collectJsxRoots(statement.expression);
    }
  });

  if (jsxRoots.length === 0) {
    throw new Error(
      `${fileName}: line ${templateStartLine || lines.length} — missing template: a .lania file must contain top-level JSX template content.`
    );
  }

  if (jsxRoots.length > 1) {
    const second = jsxRoots[1]!;
    const statementStart = second.node.getStart(templateSourceFile);
    const templateLineIndex =
      templateContent.slice(0, statementStart).split('\n').length - 1;
    const rootLine =
      templateLineNumbers[templateLineIndex] ?? templateStartLine;
    throw new Error(
      `${fileName}: line ${rootLine} — template must have a single root element, found: ${jsxRoots.map((root) => root.tag).join(', ')}.`
    );
  }

  return {
    scripts,
    styles,
    template: templateLines.join('\n'),
    templateStartLine: templateStartLine || 1,
  };
};
