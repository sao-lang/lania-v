/**
 * SSR 表达式里的 JSX 降级。
 *
 * `ssrEvaluate()` 最终用 `new Function` 执行表达式源码，因此源码里不能残留 JSX
 * 语法。这里只处理“表达式内部出现 JSX”的情况（例如 `items.map(i => <li>{i}</li>)`
 * 或 `Promise.resolve(<p>ok</p>)`），把它改写成运行时的 `ssrJsx()` 调用。
 *
 * 没有 JSX 的表达式原样返回，避免无谓重写影响已有生成代码与快照。
 */
import ts from 'typescript';

import { parseTypeScriptSource } from '../transform/parse-typescript-source';

const containsJsx = (sourceFile: ts.SourceFile): boolean => {
  let found = false;

  const visit = (node: ts.Node): void => {
    if (
      ts.isJsxElement(node) ||
      ts.isJsxSelfClosingElement(node) ||
      ts.isJsxFragment(node)
    ) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return found;
};

const call = (name: string, args: ts.Expression[]): ts.CallExpression => {
  return ts.factory.createCallExpression(
    ts.factory.createIdentifier(name),
    undefined,
    args
  );
};

const attributesToObject = (
  attributes: ts.JsxAttributes,
  sourceFile: ts.SourceFile
): ts.ObjectLiteralExpression => {
  const properties: ts.ObjectLiteralElementLike[] = [];

  for (const property of attributes.properties) {
    if (ts.isJsxSpreadAttribute(property)) {
      properties.push(ts.factory.createSpreadAssignment(property.expression));
      continue;
    }

    const name = property.name.getText(sourceFile);
    let value: ts.Expression;

    if (!property.initializer) {
      value = ts.factory.createTrue();
    } else if (ts.isStringLiteral(property.initializer)) {
      value = ts.factory.createStringLiteral(property.initializer.text);
    } else if (ts.isJsxExpression(property.initializer)) {
      value = property.initializer.expression ?? ts.factory.createTrue();
    } else {
      value = ts.factory.createStringLiteral(
        property.initializer.getText(sourceFile)
      );
    }

    properties.push(
      ts.factory.createPropertyAssignment(
        ts.factory.createStringLiteral(name),
        value
      )
    );
  }

  return ts.factory.createObjectLiteralExpression(properties, false);
};

/** 把一段可能含 JSX 的表达式转成纯 JS 表达式源码。 */
export const lowerSsrJsxExpression = (expression: string): string => {
  if (!/<\/?[A-Za-z]/.test(expression)) {
    return expression;
  }

  const sourceFile = parseTypeScriptSource(
    '__lania_ssr_expression__.tsx',
    `const __lania_ssr_expr__ = (${expression});`
  );

  if (!containsJsx(sourceFile)) {
    return expression;
  }

  const statement = sourceFile.statements[0];
  if (
    !statement ||
    !ts.isVariableStatement(statement) ||
    !statement.declarationList.declarations[0]?.initializer
  ) {
    return expression;
  }

  const transformer: ts.TransformerFactory<ts.SourceFile> = (context) => {
    function visitChild(child: ts.JsxChild): ts.Expression | null {
      if (ts.isJsxText(child)) {
        return ts.factory.createStringLiteral(child.text);
      }
      const visited = ts.visitNode(child, visit) as ts.Node;
      return ts.isExpression(visited) ? visited : null;
    }

    const childrenOf = (children: readonly ts.JsxChild[]): ts.Expression[] =>
      children
        .map(visitChild)
        .filter((child): child is ts.Expression => child !== null);

    function visit(node: ts.Node): ts.Node {
      if (ts.isJsxElement(node)) {
        return call('ssrJsx', [
          ts.factory.createStringLiteral(
            node.openingElement.tagName.getText(sourceFile)
          ),
          attributesToObject(node.openingElement.attributes, sourceFile),
          ts.factory.createArrayLiteralExpression(childrenOf(node.children)),
        ]);
      }

      if (ts.isJsxSelfClosingElement(node)) {
        return call('ssrJsx', [
          ts.factory.createStringLiteral(node.tagName.getText(sourceFile)),
          attributesToObject(node.attributes, sourceFile),
          ts.factory.createArrayLiteralExpression([]),
        ]);
      }

      if (ts.isJsxFragment(node)) {
        return call('ssrJsxFragment', [
          ts.factory.createArrayLiteralExpression(childrenOf(node.children)),
        ]);
      }

      if (ts.isJsxExpression(node)) {
        if (!node.expression) {
          return ts.factory.createNull();
        }
        return ts.visitNode(node.expression, visit) as ts.Node;
      }

      return ts.visitEachChild(node, visit, context);
    }

    return (root) => ts.visitNode(root, visit) as ts.SourceFile;
  };

  const transformed = ts.transform(sourceFile, [transformer]);
  const result = transformed.transformed[0]!;
  const initializer = (result.statements[0] as ts.VariableStatement)
    .declarationList.declarations[0]!.initializer!;
  const output = ts
    .createPrinter()
    .printNode(ts.EmitHint.Expression, initializer, result);
  transformed.dispose();
  return output;
};
