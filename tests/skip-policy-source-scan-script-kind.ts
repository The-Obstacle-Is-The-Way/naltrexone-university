import ts from '@typescript/typescript6';
import type { SkipPolicySourceFile } from './skip-policy-source-scan-files';

const CONTROL_NAME = '(?:fixme|only|runIf|skip|skipIf|todo)';
// TypeScript allows spaces, line breaks and comments between `.` and a name.
// `\s` leaves out two of its spaces: next-line and zero-width. A block comment
// after the dot keeps the file whatever follows, so no text is scanned twice for
// the comment's end.
const SPACE = String.raw`[\s\u0085\u200B]`;
const LINE_COMMENT = String.raw`\/\/.*[\n\r\u2028\u2029]`;
const DOTTED_CONTROL = new RegExp(
  String.raw`\.(?:${SPACE}|${LINE_COMMENT})*(?:${CONTROL_NAME}\b|\/\*)`,
);
const QUOTED_CONTROL = new RegExp(`(['"\`])${CONTROL_NAME}\\1`);
// Escapes that can spell any letter, so the file is parsed whatever they spell.
const CHARACTER_ESCAPE = /\\[ux0-7]/;
// A string drops any other backslash, and a line break right after one.
const DROPPED_BACKSLASH = /\\(?:\r\n|[\n\r\u2028\u2029])?/g;

export function mayContainFrameworkControl(
  source: SkipPolicySourceFile,
): boolean {
  // Candidate pruning only: the scanner's AST classifier remains authoritative.
  // It reports only `x.skip` and `x['skip']`, so a file that has these words in
  // prose alone is not parsed: parsing every such file took up to 10 s on CI.
  const { contents } = source;
  return (
    CHARACTER_ESCAPE.test(contents) ||
    DOTTED_CONTROL.test(contents) ||
    QUOTED_CONTROL.test(contents.replaceAll(DROPPED_BACKSLASH, ''))
  );
}

export function scriptKindFor(filePath: string): ts.ScriptKind {
  if (filePath.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (filePath.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (
    filePath.endsWith('.js') ||
    filePath.endsWith('.mjs') ||
    filePath.endsWith('.cjs')
  ) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}
