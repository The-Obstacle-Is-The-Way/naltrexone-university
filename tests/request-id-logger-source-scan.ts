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

function createBindingReader(declarations: Map<string, ts.Node[]>) {
  // One set for each question, since a name can be asked both.
  const seenBindings = new Set<ts.Node>();
  const seenReturns = new Set<ts.Node>();
  const seenOptions = new Set<ts.Node>();
  const resolve = (name: ts.Identifier): ts.Node[] =>
    declarations.get(name.text) ?? [];

  // Whether a function's result binds a request ID: its concise body, or any
  // `return` of its own.
  function returnsRequestId(wrapped: ts.Node): boolean {
    const node = unwrap(wrapped);
    if (seenReturns.has(node)) return false;
    seenReturns.add(node);
    if (ts.isIdentifier(node)) return resolve(node).some(returnsRequestId);
    if (!ts.isFunctionLike(node)) return false;
    const body = (node as ts.FunctionLikeDeclaration).body;
    if (!body) return false;
    if (!ts.isBlock(body)) return bindsRequestId(body);
    let found = false;
    const visit = (child: ts.Node): void => {
      if (ts.isFunctionLike(child)) return;
      if (ts.isReturnStatement(child) && child.expression) {
        found ||= bindsRequestId(child.expression);
      }
      ts.forEachChild(child, visit);
    };
    ts.forEachChild(body, visit);
    return found;
  }

  // Whether an expression is an object with a top-level `requestId` key. A
  // nested key is another object's field, such as a vendor's request ID inside
  // an error, and a function's object is not what the call binds.
  function bindsRequestId(wrapped: ts.Node): boolean {
    const node = unwrap(wrapped);
    if (ts.isObjectLiteralExpression(node)) {
      return node.properties.some((property) =>
        ts.isSpreadAssignment(property)
          ? bindsRequestId(property.expression)
          : property.name !== undefined &&
            nameText(property.name) === REQUEST_ID_BINDING,
      );
    }
    if (ts.isConditionalExpression(node)) {
      return bindsRequestId(node.whenTrue) || bindsRequestId(node.whenFalse);
    }
    if (ts.isBinaryExpression(node)) {
      return bindsRequestId(node.left) || bindsRequestId(node.right);
    }
    if (ts.isIdentifier(node)) {
      if (seenBindings.has(node)) return false;
      seenBindings.add(node);
      return resolve(node).some(bindsRequestId);
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      return returnsRequestId(node.expression);
    }
    return false;
  }

  // Whether `pino()`'s options bind a request ID to every line: in `base`, an
  // object, or in `mixin`, a function whose result is merged into each line.
  // The options may be written in the call, held by a constant, or spread
  // from one.
  function optionsBindRequestId(wrapped: ts.Node): boolean {
    const node = unwrap(wrapped);
    if (seenOptions.has(node)) return false;
    seenOptions.add(node);
    if (ts.isIdentifier(node)) return resolve(node).some(optionsBindRequestId);
    if (!ts.isObjectLiteralExpression(node)) return false;
    return node.properties.some((option) => {
      if (ts.isSpreadAssignment(option)) {
        return optionsBindRequestId(option.expression);
      }
      const name = nameText(option.name);
      if (name === null || !PINO_BINDING_OPTIONS.has(name)) return false;
      if (ts.isPropertyAssignment(option)) {
        return (
          bindsRequestId(option.initializer) ||
          returnsRequestId(option.initializer)
        );
      }
      if (ts.isShorthandPropertyAssignment(option)) {
        return bindsRequestId(option.name) || returnsRequestId(option.name);
      }
      // A method or an accessor.
      return returnsRequestId(option);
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
 * It reads one file at a time. Bindings written in the call are followed, and
 * so is a constant or a function of the same file that the call names
 * directly. Not followed: a property of an object (`context.bindings`), a
 * destructured name, a parameter, a value from another module, and a key
 * computed at run time.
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
