/**
 * `.lania.ts` 模块级 signal 裸读写改写器。
 *
 * `.lania.ts` 没有 JSX、也没有组件实例，因此不做 `this.xxx` 提升，
 * 而是直接把模块作用域里 `createSignal` / `createMemo` 绑定的裸读写
 * 改写为对 `.value` 的访问：
 * - 读 `count` → `count.value`
 * - 写 `count = x` → `count.value = x`
 * - 自增 `count++` → `count.value++`
 *
 * `watch(count, ...)` 的裸 source 仍包装为 getter，保证订阅语义不变；
 * `readonly(count)` / `isSignal(count)` / `provideContext(ctx, count)` 保留
 * signal 对象本身。
 *
 * 说明：这里与组件内改写共享同一套访问口径，但作用域是模块级，
 * 不会处理函数参数、块级局部变量或循环变量里的同名遮蔽。
 */
import ts from 'typescript';

import {
  COMPUTED_FACTORIES,
  SIGNAL_FACTORIES,
  getCallExpressionName,
} from './helpers';

const ASSIGNMENT_OPERATORS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.PlusEqualsToken,
  ts.SyntaxKind.MinusEqualsToken,
  ts.SyntaxKind.AsteriskEqualsToken,
  ts.SyntaxKind.AsteriskAsteriskEqualsToken,
  ts.SyntaxKind.SlashEqualsToken,
  ts.SyntaxKind.PercentEqualsToken,
  ts.SyntaxKind.LessThanLessThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.AmpersandEqualsToken,
  ts.SyntaxKind.BarEqualsToken,
  ts.SyntaxKind.CaretEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
]);

const isAssignmentOperatorToken = (kind: ts.SyntaxKind): boolean =>
  (kind >= ts.SyntaxKind.FirstCompoundAssignment &&
    kind <= ts.SyntaxKind.LastCompoundAssignment) ||
  ASSIGNMENT_OPERATORS.has(kind);

/** 收集模块顶层 `const x = createSignal(...)` / `createMemo(...)` 绑定名。 */
const collectModuleSignalNames = (
  sourceFile: ts.SourceFile
): { signals: Set<string>; computed: Set<string> } => {
  const signals = new Set<string>();
  const computed = new Set<string>();

  sourceFile.statements.forEach((statement) => {
    if (!ts.isVariableStatement(statement)) {
      return;
    }

    statement.declarationList.declarations.forEach((declaration) => {
      if (!ts.isIdentifier(declaration.name) || !declaration.initializer) {
        return;
      }
      if (!ts.isCallExpression(declaration.initializer)) {
        return;
      }
      const calleeName = getCallExpressionName(
        declaration.initializer.expression
      );
      if (!calleeName) {
        return;
      }
      if (SIGNAL_FACTORIES.has(calleeName)) {
        signals.add(declaration.name.text);
      } else if (COMPUTED_FACTORIES.has(calleeName)) {
        computed.add(declaration.name.text);
      }
    });
  });

  return { signals, computed };
};

/**
 * 对 `.lania.ts` 源码执行模块级 signal 裸读写改写，返回改写后的文本。
 */
export const rewriteModuleSignals = (
  source: string,
  fileName = 'module.lania.ts'
): string => {
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith('.lania.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );

  const { signals, computed } = collectModuleSignalNames(sourceFile);
  const allNames = new Set([...signals, ...computed]);

  if (allNames.size === 0) {
    return source;
  }

  const createRead = (name: string): ts.Expression =>
    ts.factory.createPropertyAccessExpression(
      ts.factory.createIdentifier(name),
      'value'
    );

  let changed = false;
  // 作用域栈：进入函数/块时收集本地声明，命中同名遮蔽的名字不再改写。
  const scopeStack: Set<string>[] = [];
  const isShadowed = (name: string): boolean =>
    scopeStack.some((scope) => scope.has(name));

  const collectOwnNames = (node: ts.Node): Set<string> => {
    const names = new Set<string>();
    const addName = (name: ts.BindingName): void => {
      if (ts.isIdentifier(name)) {
        names.add(name.text);
      } else {
        name.elements.forEach((element) => {
          if (!ts.isOmittedExpression(element)) {
            addName(element.name);
          }
        });
      }
    };

    // 模块顶层（SourceFile）的 signal 声明本身不是遮蔽，跳过它，
    // 只收集块/函数作用域里对内层同名变量的遮蔽。
    if (ts.isBlock(node)) {
      node.statements.forEach((statement) => {
        if (ts.isVariableStatement(statement)) {
          statement.declarationList.declarations.forEach((declaration) =>
            addName(declaration.name)
          );
        } else if (
          (ts.isFunctionDeclaration(statement) ||
            ts.isClassDeclaration(statement)) &&
          statement.name
        ) {
          names.add(statement.name.text);
        }
      });
    }
    if (
      ts.isFunctionLike(node) ||
      ts.isArrowFunction(node) ||
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isMethodDeclaration(node)
    ) {
      (node as ts.FunctionLikeDeclaration).parameters.forEach((parameter) =>
        addName(parameter.name)
      );
    }
    return names;
  };

  const visit: ts.Visitor = (node) => {
    if (
      ts.isSourceFile(node) ||
      ts.isBlock(node) ||
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isClassDeclaration(node)
    ) {
      scopeStack.push(collectOwnNames(node));
      const visited = ts.visitEachChild(node, visit, undefined as never);
      scopeStack.pop();
      return visited;
    }

    if (
      ts.isBinaryExpression(node) &&
      isAssignmentOperatorToken(node.operatorToken.kind) &&
      ts.isIdentifier(node.left) &&
      allNames.has(node.left.text) &&
      !isShadowed(node.left.text)
    ) {
      changed = true;
      return ts.factory.updateBinaryExpression(
        node,
        ts.factory.createPropertyAccessExpression(
          ts.factory.createIdentifier(node.left.text),
          'value'
        ),
        node.operatorToken,
        ts.visitNode(node.right, visit) as ts.Expression
      );
    }

    if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken ||
        node.operator === ts.SyntaxKind.MinusMinusToken) &&
      ts.isIdentifier(node.operand) &&
      allNames.has(node.operand.text) &&
      !isShadowed(node.operand.text)
    ) {
      changed = true;
      const operand = createRead(node.operand.text);
      return ts.isPrefixUnaryExpression(node)
        ? ts.factory.updatePrefixUnaryExpression(node, operand)
        : ts.factory.updatePostfixUnaryExpression(node, operand);
    }

    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'watch'
    ) {
      const nextArguments = node.arguments.map((argument, index) => {
        if (
          index === 0 &&
          ts.isIdentifier(argument) &&
          allNames.has(argument.text) &&
          !isShadowed(argument.text)
        ) {
          changed = true;
          return ts.factory.createArrowFunction(
            undefined,
            undefined,
            [],
            undefined,
            ts.factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
            createRead(argument.text)
          );
        }
        if (index === 0 && ts.isArrayLiteralExpression(argument)) {
          return ts.factory.updateArrayLiteralExpression(
            argument,
            argument.elements.map((element) => {
              if (
                ts.isIdentifier(element) &&
                allNames.has(element.text) &&
                !isShadowed(element.text)
              ) {
                changed = true;
                return ts.factory.createArrowFunction(
                  undefined,
                  undefined,
                  [],
                  undefined,
                  ts.factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
                  createRead(element.text)
                );
              }
              return ts.visitNode(element, visit) as ts.Expression;
            })
          );
        }
        return ts.visitNode(argument, visit) as ts.Expression;
      });
      return ts.factory.updateCallExpression(
        node,
        node.expression,
        node.typeArguments,
        nextArguments
      );
    }

    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      (node.expression.text === 'readonly' ||
        node.expression.text === 'isSignal' ||
        node.expression.text === 'provideContext')
    ) {
      // 需要 Signal 对象的实参保持原样。
      return node;
    }

    if (
      ts.isIdentifier(node) &&
      allNames.has(node.text) &&
      !isShadowed(node.text) &&
      !isDeclarationSite(node) &&
      !isMemberName(node) &&
      // `count.value` / `count.peek` 显式访问保持原样，不二次包裹。
      !(
        ts.isPropertyAccessExpression(node.parent) &&
        node.parent.expression === node
      )
    ) {
      changed = true;
      return createRead(node.text);
    }

    return ts.visitEachChild(node, visit, undefined as never);
  };

  const transformed = ts.transform(sourceFile, [
    () => (root) => ts.visitNode(root, visit) as ts.SourceFile,
  ]);
  const result = transformed.transformed[0] as ts.SourceFile;
  transformed.dispose();

  if (!changed) {
    return source;
  }

  return printer.printFile(result);
};

const isDeclarationSite = (node: ts.Identifier): boolean => {
  const parent = node.parent;
  return (
    (ts.isVariableDeclaration(parent) && parent.name === node) ||
    ts.isParameter(parent) ||
    ts.isBindingElement(parent) ||
    ts.isFunctionDeclaration(parent) ||
    ts.isClassDeclaration(parent) ||
    ts.isImportSpecifier(parent)
  );
};

const isMemberName = (node: ts.Identifier): boolean => {
  const parent = node.parent;
  return (
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    (ts.isPropertyAssignment(parent) && parent.name === node) ||
    (ts.isMethodDeclaration(parent) && parent.name === node) ||
    ts.isShorthandPropertyAssignment(parent)
  );
};

const printer = ts.createPrinter({ removeComments: false });
