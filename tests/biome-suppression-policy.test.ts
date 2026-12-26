import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const biome = resolve('node_modules/.bin/biome');
let fixtureRoot: string;

beforeAll(() => {
  fixtureRoot = mkdtempSync(join(tmpdir(), 'biome-suppression-policy-'));
  const config = JSON.parse(readFileSync('biome.json', 'utf8'));
  config.vcs.enabled = false;
  writeFileSync(join(fixtureRoot, 'biome.json'), JSON.stringify(config));
});

afterAll(() => {
  rmSync(fixtureRoot, { recursive: true, force: true });
});

function lint(filePath: string, contents: string) {
  const fixture = join(fixtureRoot, filePath);
  mkdirSync(dirname(fixture), { recursive: true });
  writeFileSync(fixture, contents);
  return spawnSync(biome, ['lint', '--error-on-warnings', filePath], {
    cwd: fixtureRoot,
    encoding: 'utf8',
  });
}

const LINE_SUPPRESSION = '// biome-ignore lint/suspicious/noDebugger: probe';

describe('Biome line lint suppressions', () => {
  it('reports the probe rule when nothing suppresses it', () => {
    const result = lint('lib/line-suppression.ts', 'debugger;\n');

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('lint/suspicious/noDebugger');
  });

  it('accepts a suppression while its code triggers the rule', () => {
    const result = lint(
      'lib/line-suppression.ts',
      `${LINE_SUPPRESSION}\ndebugger;\n`,
    );

    expect(result.status).toBe(0);
  });

  it('rejects a suppression once its code no longer triggers the rule', () => {
    const result = lint(
      'lib/line-suppression.ts',
      `${LINE_SUPPRESSION}\nexport const value = 1;\n`,
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('suppressions/unused');
  });
});

// Biome reports an unused line lint suppression (`biome-ignore lint/...`), so lint fails
// once the code stops triggering the rule. It reports neither an unused range
// (`biome-ignore-start`/`-end`) nor an unused file suppression
// (`biome-ignore-all`), so those could outlive their reason unnoticed.
const NON_EXPIRING_SUPPRESSION = /biome-ignore-(?:start|end|all)\b/;
const THIS_FILE = 'tests/biome-suppression-policy.test.ts';

describe('Biome suppression forms', () => {
  it.each([
    [
      'a range suppression',
      '// biome-ignore-start lint/suspicious/noDebugger: probe\nexport const value = 1;\n// biome-ignore-end lint/suspicious/noDebugger: probe\n',
    ],
    [
      'a file suppression',
      '// biome-ignore-all lint/suspicious/noDebugger: probe\nexport const value = 1;\n',
    ],
  ])('does not report %s once it is unused', (_form, contents) => {
    expect(lint('lib/unused-suppression.ts', contents).status).toBe(0);
  });

  it('uses only line lint suppressions in tracked source files', () => {
    const offenders = execFileSync('git', ['ls-files', '-z'], {
      encoding: 'utf8',
    })
      .split('\0')
      .filter((path) => /\.(?:[cm]?[jt]sx?|jsonc?|css)$/.test(path))
      .filter((path) => path !== THIS_FILE)
      // A deleted file stays listed until the deletion is staged.
      .filter((path) => existsSync(path))
      .filter((path) =>
        NON_EXPIRING_SUPPRESSION.test(readFileSync(path, 'utf8')),
      );

    expect(offenders).toEqual([]);
  });
});
