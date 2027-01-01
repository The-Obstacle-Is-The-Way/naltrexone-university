import ts from '@typescript/typescript6';
import { describe, expect, it } from 'vitest';
import { readProductionArchitectureSources } from './architecture-boundary-source-scan';

const sessionPage = 'app/(app)/app/practice/[sessionId]/';

function rawConflictLines(filePath: string, contents: string): number[] {
  const source = ts.createSourceFile(
    filePath,
    contents,
    ts.ScriptTarget.Latest,
  );
  const lines: number[] = [];
  function visit(node: ts.Node) {
    if (ts.isStringLiteralLike(node) && node.text === 'CONFLICT') {
      lines.push(
        source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
      );
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return lines;
}

// DEBT-557: raw conflict codes cannot tell this page whether to show results.
// Keep their interpretation in the shared reason helpers.
describe('practice session conflict routing', () => {
  it('rejects a bare refusal even when it could mean that a session ended', () => {
    expect(
      rawConflictLines(
        'example.ts',
        "if (reply.error.code === 'CONFLICT') loadResults();",
      ),
    ).toEqual([1]);
  });

  it('allows a comment and a call to the reason discriminator', () => {
    expect(
      rawConflictLines(
        'example.ts',
        "// 'CONFLICT' alone is ambiguous.\nif (isPracticeSessionAlreadyEndedActionConflict(reply)) loadResults();",
      ),
    ).toEqual([]);
  });

  it('keeps the session page on the shared reason helpers', () => {
    const files = readProductionArchitectureSources().filter(({ filePath }) =>
      filePath.startsWith(sessionPage),
    );
    expect(files.map(({ filePath }) => filePath)).toContain(
      `${sessionPage}practice-session-page-logic.ts`,
    );
    expect(
      files.flatMap(({ filePath, contents }) =>
        rawConflictLines(filePath, contents).map(
          (line) => `${filePath}:${line}`,
        ),
      ),
    ).toEqual([]);
  });
});
