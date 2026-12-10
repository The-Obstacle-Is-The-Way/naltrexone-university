import ts from '@typescript/typescript6';

type Source = { filePath: string; contents: string };

const REQUEST_ID_BINDING = 'requestId';
// Pino's two ways to bind fields to a logger that already exists.
const BINDING_METHODS = new Set(['child', 'setBindings']);
// Its two options that bind them to every line of a new one: `base` is an
// object, and `mixin` a function whose result joins each line.
const PINO_BASE = 'base';
const PINO_MIXIN = 'mixin';
const PINO = 'pino';
const DEFAULT_EXPORT = 'default';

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
// name are both followed.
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

// The names a file knows pino by: `pino`, and whatever it imports the module,
// its default export or its `pino` export as.
function collectPinoNames(file: ts.SourceFile): Set<string> {
  const names = new Set([PINO]);
  for (const statement of file.statements) {
    if (
      ts.isImportEqualsDeclaration(statement) &&
      ts.isExternalModuleReference(statement.moduleReference) &&
      ts.isStringLiteral(statement.moduleReference.expression) &&
      statement.moduleReference.expression.text === PINO
    ) {
      names.add(statement.name.text);
    }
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
    if (bindings === undefined) continue;
    if (ts.isNamespaceImport(bindings)) {
      names.add(bindings.name.text);
      continue;
    }
    for (const element of bindings.elements) {
      const imported = (element.propertyName ?? element.name).text;
      if (imported === PINO || imported === DEFAULT_EXPORT) {
        names.add(element.name.text);
      }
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

// What a member gives its option: a property's value, what a getter returns,
// or the method itself. A setter gives nothing.
function memberValues(
  member: Exclude<ts.ObjectLiteralElementLike, ts.SpreadAssignment>,
): ts.Node[] {
  if (ts.isPropertyAssignment(member)) return [member.initializer];
  if (ts.isShorthandPropertyAssignment(member)) return [member.name];
  if (ts.isGetAccessorDeclaration(member)) return functionResults(member);
  return ts.isMethodDeclaration(member) ? [member] : [];
}

// The nodes an expression may evaluate to, as far as one file shows. Every
// question the guard asks is asked of these, so each follows the same shapes.
function createValueReader(declarations: Map<string, ts.Node[]>) {
  // What each node may evaluate to, as found so far. A set only grows.
  const known = new Map<ts.Node, Set<ts.Node>>();
  let grew = false;

  // One pass reads each node once, from what is known of the others, so a
  // cycle ends and a name many branches share costs one read.
  function read(wrapped: ts.Node, pass: Set<ts.Node>): Set<ts.Node> {
    const node = unwrap(wrapped);
    const found = known.get(node) ?? new Set<ts.Node>();
    known.set(node, found);
    if (pass.has(node)) return found;
    pass.add(node);
    const each = (nodes: readonly ts.Node[]) =>
      nodes.flatMap((next) => [...read(next, pass)]);
    for (const value of follow(node, each)) {
      if (!found.has(value)) {
        found.add(value);
        grew = true;
      }
    }
    return found;
  }

  // Passes repeat until one adds nothing, so what a cycle gives back only on
  // a later pass is found too.
  function values(expression: ts.Node): ts.Node[] {
    let found: Set<ts.Node>;
    do {
      grew = false;
      found = read(expression, new Set());
    } while (grew);
    return [...found];
  }

  // A conditional gives either branch, `||` and `??` either operand, `&&` and
  // a comma the right operand, and a call what the function it names or
  // writes returns. A name gives what the file declares under it, and itself,
  // since an import and a local can share it. No other operator is followed:
  // a comparison gives a boolean, never an operand. What is left is the node
  // itself.
  function follow(
    node: ts.Node,
    each: (nodes: readonly ts.Node[]) => ts.Node[],
  ): ts.Node[] {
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
    if (ts.isIdentifier(node)) {
      return [node, ...each(declarations.get(node.text) ?? [])];
    }
    if (ts.isCallExpression(node)) {
      const called = each([node.expression]).filter(ts.isFunctionLike);
      return each(called.flatMap(functionResults));
    }
    return [node];
  }

  return values;
}

function createBindingReader(values: (expression: ts.Node) => ts.Node[]) {
  // The object literals already asked each question, so a cycle ends.
  const seenBindings = new Set<ts.Node>();
  const seenOptions = new Set<ts.Node>();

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

  // Whether `pino()`'s options bind a request ID to every line.
  function optionsBindRequestId(expression: ts.Node): boolean {
    return objects(expression).some((options) => {
      if (seenOptions.has(options)) return false;
      seenOptions.add(options);
      return options.properties.some((option) => {
        if (ts.isSpreadAssignment(option)) {
          return optionsBindRequestId(option.expression);
        }
        const optionNames = names(option.name);
        return memberValues(option).some(
          (value) =>
            (optionNames.includes(PINO_BASE) && bindsRequestId(value)) ||
            (optionNames.includes(PINO_MIXIN) && returnsRequestId(value)),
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
 * `pino()` given one in `base` or in what `mixin` returns.
 *
 * It reads one file at a time, and follows these shapes and no others, in the
 * call's first argument and in what is called:
 *
 * - a value inside parentheses, a type or non-null assertion, or `await`;
 * - either branch of a conditional, either operand of `||` or `??`, and the
 *   right operand of `&&` or a comma;
 * - the initializer of a variable of the same file, and what a function of the
 *   same file returns, when the call names that function or writes it;
 * - a spread of any of those, and a key or a method name held by a constant
 *   of the same file;
 * - `pino` under the name the file imports it by, its `default`, and a method
 *   named `pino`.
 *
 * So it does not see a property of an object (`context.bindings`), a
 * destructured name, a parameter, an assignment after the declaration, a
 * value another module made or changed, pino loaded under another name by a
 * `require()` call that is not an import, or pino's other options that
 * rewrite a line (`formatters`, `hooks`, `serializers`).
 *
 * Where it cannot tell, it reports. Scope is not modeled: a name is read as
 * itself and as every variable and function the file declares under it, so a
 * parameter that shares the name of one is read as that one, and whatever
 * bears a name pino goes by is read as pino. The object a method is called on
 * is not checked, a `requestId` key counts whatever its value, and a
 * function's result is what it returns, awaited or not.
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
    const values = createValueReader(collectDeclarations(file));
    const pinoNames = collectPinoNames(file);
    const isPinoName = (node: ts.Node): boolean =>
      ts.isIdentifier(node) && pinoNames.has(node.text);

    const callBindsRequestId = (call: ts.CallExpression): boolean => {
      const [first] = call.arguments;
      if (first === undefined) return false;
      const { bindsRequestId, optionsBindRequestId, texts } =
        createBindingReader(values);
      const callees = values(call.expression);
      const members = callees.flatMap((callee) => {
        if (ts.isPropertyAccessExpression(callee)) {
          return [{ names: [callee.name.text], object: callee.expression }];
        }
        return ts.isElementAccessExpression(callee)
          ? [
              {
                names: texts(callee.argumentExpression),
                object: callee.expression,
              },
            ]
          : [];
      });
      const methods = members.flatMap((member) => member.names);
      // What is called may be either, so each reading is asked.
      const callsBindingMethod = methods.some((method) =>
        BINDING_METHODS.has(method),
      );
      if (callsBindingMethod && bindsRequestId(first)) return true;
      const callsPino =
        methods.includes(PINO) ||
        callees.some(isPinoName) ||
        members.some(
          (member) =>
            member.names.includes(DEFAULT_EXPORT) &&
            values(member.object).some(isPinoName),
        );
      return callsPino && optionsBindRequestId(first);
    };

    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && callBindsRequestId(node)) {
        // Where the callee ends, so a chained call is reported on its own
        // line.
        const { line } = file.getLineAndCharacterOfPosition(
          node.expression.getEnd(),
        );
        issues.push(`${source.filePath}:${line + 1}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return issues;
}
