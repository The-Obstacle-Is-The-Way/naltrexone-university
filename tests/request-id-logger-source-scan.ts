import ts from '@typescript/typescript6';

type Source = { filePath: string; contents: string };

const REQUEST_ID_BINDING = 'requestId';
// Pino's two ways to bind fields to a logger that already exists, and its two
// options that bind them to every line of a new one.
const BINDING_METHODS = new Set(['child', 'setBindings']);
const PINO_BINDING_OPTIONS = new Set(['base', 'mixin']);
const PINO = 'pino';

// The expression inside syntax that passes its operand's value on unchanged:
// parentheses, the type-only wrappers and `await`.
function unwrap(node: ts.Node): ts.Node {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isAwaitExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

// What a name stands for in its file: each variable's initializer and each
// function declared under it. Scope is not modeled, so two declarations of a
// name are both followed, which errs toward reporting.
function collectDeclarations(file: ts.SourceFile): Map<string, ts.Node[]> {
  const declarations = new Map<string, ts.Node[]>();
  const add = (name: string, node: ts.Node) => {
    declarations.set(name, [...(declarations.get(name) ?? []), node]);
  };
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer
    ) {
      add(node.name.text, node.initializer);
    }
    if (ts.isFunctionDeclaration(node) && node.name) {
      add(node.name.text, node);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return declarations;
}

// The names a file calls pino by: `pino`, and whatever it imports the
// module's default or `pino` export as.
function collectPinoNames(file: ts.SourceFile): Set<string> {
  const names = new Set([PINO]);
  for (const statement of file.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== PINO
    ) {
      continue;
    }
    const clause = statement.importClause;
    if (clause?.name) names.add(clause.name.text);
    const bindings = clause?.namedBindings;
    if (bindings === undefined || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      const imported = (element.propertyName ?? element.name).text;
      if (imported === PINO) names.add(element.name.text);
    }
  }
  return names;
}

// The expressions a function gives back: its concise body, or each `return`
// of its own.
function functionResults(fn: ts.SignatureDeclaration): ts.Expression[] {
  const body = (fn as ts.FunctionLikeDeclaration).body;
  if (!body) return [];
  if (!ts.isBlock(body)) return [body];
  const results: ts.Expression[] = [];
  const visit = (child: ts.Node): void => {
    if (ts.isFunctionLike(child)) return;
    if (ts.isReturnStatement(child) && child.expression) {
      results.push(child.expression);
    }
    ts.forEachChild(child, visit);
  };
  ts.forEachChild(body, visit);
  return results;
}

function createBindingReader(declarations: Map<string, ts.Node[]>) {
  // The object literals already asked each question, so a cycle ends.
  const seenBindings = new Set<ts.Node>();
  const seenOptions = new Set<ts.Node>();

  // The nodes an expression may evaluate to, as far as one file shows. Every
  // question below is asked of these, so each follows the same shapes: a
  // conditional gives either branch, `||` and `??` either operand, `&&` and a
  // comma the right operand, a name what the file declares under it, and a
  // call what the function it names or writes returns. Any other operator
  // gives a new value, never an operand: `context !== null` is a boolean.
  // What is left is the node itself.
  function values(wrapped: ts.Node, seen = new Set<ts.Node>()): ts.Node[] {
    const node = unwrap(wrapped);
    if (seen.has(node)) return [];
    seen.add(node);
    const each = (nodes: readonly ts.Node[]) =>
      nodes.flatMap((next) => values(next, seen));
    if (ts.isConditionalExpression(node)) {
      return each([node.whenTrue, node.whenFalse]);
    }
    if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind;
      if (
        operator === ts.SyntaxKind.AmpersandAmpersandToken ||
        operator === ts.SyntaxKind.CommaToken
      ) {
        return each([node.right]);
      }
      if (
        operator === ts.SyntaxKind.BarBarToken ||
        operator === ts.SyntaxKind.QuestionQuestionToken
      ) {
        return each([node.left, node.right]);
      }
    }
    if (ts.isIdentifier(node)) return each(declarations.get(node.text) ?? []);
    if (ts.isCallExpression(node)) {
      const called = each([node.expression]).filter(ts.isFunctionLike);
      return each(called.flatMap(functionResults));
    }
    return [node];
  }

  const functions = (expression: ts.Node) =>
    values(expression).filter(ts.isFunctionLike);
  const objects = (expression: ts.Node) =>
    values(expression).filter(ts.isObjectLiteralExpression);
  // The strings an expression may be, for a key or a method name.
  const texts = (expression: ts.Node) =>
    values(expression)
      .filter(ts.isStringLiteralLike)
      .map((literal) => literal.text);

  // A member's name: as written, or what a computed key may be.
  function names(name: ts.PropertyName): string[] {
    if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) {
      return [name.text];
    }
    return ts.isComputedPropertyName(name) ? texts(name.expression) : [];
  }

  // Whether an expression is an object with a top-level `requestId` key. A
  // nested key is another object's field, such as a vendor's request ID inside
  // an error, and a function's object is not what the call binds.
  function bindsRequestId(expression: ts.Node): boolean {
    return objects(expression).some((object) => {
      if (seenBindings.has(object)) return false;
      seenBindings.add(object);
      return object.properties.some((property) =>
        ts.isSpreadAssignment(property)
          ? bindsRequestId(property.expression)
          : names(property.name).includes(REQUEST_ID_BINDING),
      );
    });
  }

  // Whether a function's result binds a request ID.
  const returnsRequestId = (expression: ts.Node): boolean =>
    functions(expression).flatMap(functionResults).some(bindsRequestId);

  // Whether an option's value binds a request ID: `base` is an object, and
  // `mixin` a function whose result is merged into each line.
  const valueBindsRequestId = (value: ts.Node): boolean =>
    bindsRequestId(value) || returnsRequestId(value);

  // Whether `pino()`'s options bind a request ID to every line.
  function optionsBindRequestId(expression: ts.Node): boolean {
    return objects(expression).some((options) => {
      if (seenOptions.has(options)) return false;
      seenOptions.add(options);
      return options.properties.some((option) => {
        if (ts.isSpreadAssignment(option)) {
          return optionsBindRequestId(option.expression);
        }
        if (
          !names(option.name).some((name) => PINO_BINDING_OPTIONS.has(name))
        ) {
          return false;
        }
        if (ts.isPropertyAssignment(option)) {
          return valueBindsRequestId(option.initializer);
        }
        if (ts.isShorthandPropertyAssignment(option)) {
          return valueBindsRequestId(option.name);
        }
        // A getter returns the option's value. A method is the value.
        return functionResults(option).some(
          ts.isGetAccessorDeclaration(option)
            ? valueBindsRequestId
            : bindsRequestId,
        );
      });
    });
  }

  return { bindsRequestId, optionsBindRequestId, texts };
}

/**
 * DEBT-528 step 1: the app no longer makes its own request IDs. Vercel puts
 * its request ID on every runtime log line, so an app-made one adds a second,
 * unrelated ID to the same lines. This reports each call that binds a
 * top-level `requestId` to a logger: `.child()` and `.setBindings()`, and
 * `pino()` given one in `base` or `mixin`.
 *
 * It reads one file at a time, and follows these shapes and no others:
 *
 * - a value written in the call, inside parentheses, a type assertion or
 *   `await`;
 * - either branch of a conditional, either operand of `||` or `??`, and the
 *   right operand of `&&` or a comma;
 * - the initializer of a variable of the same file, and what a function of the
 *   same file returns, when the call names that function or writes it;
 * - a spread of any of those, and a key or a method name held by a constant
 *   of the same file;
 * - `pino` under the name the file imports it by.
 *
 * So it does not see a property of an object (`context.bindings`), a
 * destructured name, a parameter, a reassignment, a value another module made
 * or changed, or pino's other options that rewrite a line (`formatters`,
 * `hooks`, `serializers`).
 */
export function collectRequestIdLoggerChildren(
  sources: readonly Source[],
): string[] {
  const issues: string[] = [];
  for (const source of sources) {
    const file = ts.createSourceFile(
      source.filePath,
      source.contents,
      ts.ScriptTarget.Latest,
      true,
      source.filePath.endsWith('tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const declarations = collectDeclarations(file);
    const pinoNames = collectPinoNames(file);

    const callBindsRequestId = (call: ts.CallExpression): boolean => {
      const [first] = call.arguments;
      if (first === undefined) return false;
      const { bindsRequestId, optionsBindRequestId, texts } =
        createBindingReader(declarations);
      const callee = call.expression;
      if (ts.isIdentifier(callee)) {
        return pinoNames.has(callee.text) && optionsBindRequestId(first);
      }
      const methods = ts.isPropertyAccessExpression(callee)
        ? [callee.name.text]
        : ts.isElementAccessExpression(callee)
          ? texts(callee.argumentExpression)
          : [];
      if (methods.some((method) => BINDING_METHODS.has(method))) {
        return bindsRequestId(first);
      }
      return methods.includes(PINO) && optionsBindRequestId(first);
    };

    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && callBindsRequestId(node)) {
        const { line } = file.getLineAndCharacterOfPosition(node.getStart());
        issues.push(`${source.filePath}:${line + 1}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return issues;
}
