import ts from '@typescript/typescript6';

type Source = { filePath: string; contents: string };

const REQUEST_ID_BINDING = 'requestId';
// Pino's two ways to bind fields to a logger that already exists, and its two
// options that bind them to every line of a new one.
const BINDING_METHODS = new Set(['child', 'setBindings']);
const PINO_BINDING_OPTIONS = new Set(['base', 'mixin']);

function nameText(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  if (ts.isComputedPropertyName(name)) {
    return ts.isStringLiteralLike(name.expression)
      ? name.expression.text
      : null;
  }
  return null;
}

// The expression inside parentheses and type-only wrappers.
function unwrap<T extends ts.Node>(node: T): ts.Node {
  let current: ts.Node = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function calledMethod(callee: ts.Expression): string | null {
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  if (
    ts.isElementAccessExpression(callee) &&
    ts.isStringLiteralLike(callee.argumentExpression)
  ) {
    return callee.argumentExpression.text;
  }
  return null;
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
  // conditional gives either branch, `||` and `??` either operand, `&&` its
  // right operand, a name what the file declares under it, and a call of a
  // named function what that function returns. Any other operator gives a new
  // value, never an operand: `context !== null` is a boolean. What is left is
  // the node itself.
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
      if (operator === ts.SyntaxKind.AmpersandAmpersandToken) {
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
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      return each(functions(node.expression, seen).flatMap(functionResults));
    }
    return [node];
  }

  const functions = (node: ts.Node, seen?: Set<ts.Node>) =>
    values(node, seen).filter(ts.isFunctionLike);
  const objects = (node: ts.Node) =>
    values(node).filter(ts.isObjectLiteralExpression);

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
          : property.name !== undefined &&
            nameText(property.name) === REQUEST_ID_BINDING,
      );
    });
  }

  // Whether a function's result binds a request ID.
  const returnsRequestId = (expression: ts.Node): boolean =>
    functions(expression).flatMap(functionResults).some(bindsRequestId);

  const valueBindsRequestId = (value: ts.Node): boolean =>
    bindsRequestId(value) || returnsRequestId(value);

  // Whether `pino()`'s options bind a request ID to every line: in `base`, an
  // object, or in `mixin`, a function whose result is merged into each line.
  function optionsBindRequestId(expression: ts.Node): boolean {
    return objects(expression).some((options) => {
      if (seenOptions.has(options)) return false;
      seenOptions.add(options);
      return options.properties.some((option) => {
        if (ts.isSpreadAssignment(option)) {
          return optionsBindRequestId(option.expression);
        }
        const name = nameText(option.name);
        if (name === null || !PINO_BINDING_OPTIONS.has(name)) return false;
        if (ts.isPropertyAssignment(option)) {
          return valueBindsRequestId(option.initializer);
        }
        if (ts.isShorthandPropertyAssignment(option)) {
          return valueBindsRequestId(option.name);
        }
        // A method or an accessor is itself the function.
        return functionResults(option).some(bindsRequestId);
      });
    });
  }

  return { bindsRequestId, optionsBindRequestId };
}

/**
 * DEBT-528 step 1: the app no longer makes its own request IDs. Vercel puts
 * its request ID on every runtime log line, so an app-made one adds a second,
 * unrelated ID to the same lines. This reports each call that binds a
 * top-level `requestId` to a logger: `.child()` and `.setBindings()`, and
 * `pino()` given one in `base` or `mixin`.
 *
 * It reads one file at a time. Bindings and options written in the call are
 * followed, and so is a constant or a function of the same file that the call
 * names directly, through a conditional or a logical operator. Not followed: a
 * property of an object (`context.bindings`), a destructured name, a
 * parameter, a value from another module, and a key computed at run time.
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

    const callBindsRequestId = (call: ts.CallExpression): boolean => {
      const { bindsRequestId, optionsBindRequestId } =
        createBindingReader(declarations);
      const [first] = call.arguments;
      if (first === undefined) return false;
      const method = calledMethod(call.expression);
      if (method !== null && BINDING_METHODS.has(method)) {
        return bindsRequestId(first);
      }
      return (
        ts.isIdentifier(call.expression) &&
        call.expression.text === 'pino' &&
        optionsBindRequestId(first)
      );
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
