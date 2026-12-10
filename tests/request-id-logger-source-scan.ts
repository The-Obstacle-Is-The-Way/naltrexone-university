import ts from '@typescript/typescript6';

type Source = { filePath: string; contents: string };

const REQUEST_ID_BINDING = 'requestId';

function propertyNameText(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  if (ts.isComputedPropertyName(name)) {
    return ts.isStringLiteralLike(name.expression)
      ? name.expression.text
      : null;
  }
  return null;
}

// A binding the call itself sets: a key of the object passed to `.child()`,
// spread or conditional parts included. A function inside the argument is not
// read, since its object is not what the call binds.
function setsRequestId(node: ts.Node): boolean {
  if (ts.isFunctionLike(node)) return false;
  if (
    (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
    propertyNameText(node.name) === REQUEST_ID_BINDING
  ) {
    return true;
  }
  return ts.forEachChild(node, setsRequestId) ?? false;
}

/**
 * DEBT-528 step 1: the app no longer makes its own request IDs. Vercel puts
 * its request ID on every runtime log line, so an app-made one adds a second,
 * unrelated ID to the same lines. This reports each logger `.child()` call
 * that binds `requestId`.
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
    const visit = (node: ts.Node): void => {
      const bindings = ts.isCallExpression(node)
        ? node.arguments[0]
        : undefined;
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'child' &&
        bindings !== undefined &&
        setsRequestId(bindings)
      ) {
        const { line } = file.getLineAndCharacterOfPosition(node.getStart());
        issues.push(`${source.filePath}:${line + 1}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return issues;
}
