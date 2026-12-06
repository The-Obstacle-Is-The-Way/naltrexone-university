import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

// DEBT-514: sessions share clones, so a pre-commit hook that writes or stages
// anything can put another session's edit into a commit. The hook must only
// read: refuse a staged path whose working copy differs, then check the staged
// paths with Biome. Each case runs the real hook and the real Biome in a
// disposable repository; only `pnpm` is replaced, by a script that records its
// arguments and runs Biome for `pnpm exec biome`.

const ROOT = process.cwd();
const HOOK = path.join(ROOT, '.husky', 'pre-commit');
const BIOME = path.join(ROOT, 'node_modules', '.bin', 'biome');
const BIOME_CHECK = 'exec biome check --staged --no-errors-on-unmatched';

const FORMATTED = 'export const answer = 1;\n';
const UNFORMATTED = 'export const answer  =  1\n';

type Repository = {
  directory: string;
  git: (...args: string[]) => string;
  write: (file: string, text: string) => void;
  read: (file: string) => string;
  runHook: () => { status: number | null; stderr: string };
  pnpmCalls: () => string[];
  duringHook: (script: string) => void;
};

let directories: string[] = [];

afterEach(() => {
  for (const directory of directories) {
    rmSync(directory, { recursive: true, force: true });
  }
  directories = [];
});

// Inherited GIT_* variables (set inside git hooks) would redirect these
// commands to the enclosing repository, so the child environment drops them.
function isolatedEnv(home: string, bin: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of Object.keys(env)) {
    if (name.startsWith('GIT_')) delete env[name];
  }
  return Object.assign(env, {
    HOME: home,
    PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
    GIT_CONFIG_GLOBAL: path.join(home, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.com',
    GIT_COMMITTER_NAME: 'Fixture',
    GIT_COMMITTER_EMAIL: 'fixture@example.com',
    PNPM_CALLS: path.join(home, 'pnpm-calls.log'),
    DURING_HOOK: path.join(home, 'during-hook.sh'),
    REAL_BIOME: BIOME,
  });
}

function createRepository(): Repository {
  const home = mkdtempSync(path.join(tmpdir(), 'pre-commit-hook-'));
  directories.push(home);
  const directory = path.join(home, 'repo');
  const bin = path.join(home, 'bin');
  mkdirSync(directory);
  mkdirSync(bin);
  writeFileSync(
    path.join(bin, 'pnpm'),
    [
      '#!/bin/sh',
      'printf "%s\\n" "$*" >> "$PNPM_CALLS"',
      '[ -f "$DURING_HOOK" ] && sh "$DURING_HOOK"',
      'if [ "$1" = exec ] && [ "$2" = biome ]; then',
      '  shift 2',
      '  exec "$REAL_BIOME" "$@"',
      'fi',
      'exit 0',
      '',
    ].join('\n'),
  );
  chmodSync(path.join(bin, 'pnpm'), 0o755);
  const env = isolatedEnv(home, bin);

  const git = (...args: string[]) => {
    const result = spawnSync('git', args, {
      cwd: directory,
      env,
      encoding: 'utf8',
    });
    if (result.status !== 0) {
      throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
    }
    return result.stdout;
  };

  git('init', '--quiet', '--initial-branch=dev');
  copyFileSync(
    path.join(ROOT, 'biome.json'),
    path.join(directory, 'biome.json'),
  );
  writeFileSync(path.join(directory, 'answer.ts'), FORMATTED);
  writeFileSync(path.join(directory, 'notes.md'), 'notes\n');
  git('add', '.');
  git('commit', '--quiet', '--no-verify', '-m', 'Start');

  return {
    directory,
    git,
    write: (file, text) => writeFileSync(path.join(directory, file), text),
    read: (file) => readFileSync(path.join(directory, file), 'utf8'),
    runHook: () => {
      // Husky 9 runs each hook as `sh -e <hook>` from the repository root.
      const result = spawnSync('sh', ['-e', HOOK], {
        cwd: directory,
        env,
        encoding: 'utf8',
      });
      return { status: result.status, stderr: result.stderr };
    },
    pnpmCalls: () =>
      existsSync(env.PNPM_CALLS as string)
        ? readFileSync(env.PNPM_CALLS as string, 'utf8')
            .split('\n')
            .filter(Boolean)
        : [],
    duringHook: (script) => writeFileSync(env.DURING_HOOK as string, script),
  };
}

describe('pre-commit hook (DEBT-514)', () => {
  it('refuses a staged path that also has unstaged changes, before Biome runs', () => {
    const repository = createRepository();
    repository.write('answer.ts', 'export const answer = 2;\n');
    repository.git('add', 'answer.ts');
    repository.write('answer.ts', 'export const answer = 3;\n');

    const result = repository.runHook();

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('answer.ts');
    expect(repository.pnpmCalls()).toEqual([]);
  });

  it('fails on a Biome error in a staged file and changes neither the index nor the file', () => {
    const repository = createRepository();
    repository.write('answer.ts', UNFORMATTED);
    repository.git('add', 'answer.ts');
    const stagedBefore = repository.git('diff', '--cached');

    const result = repository.runHook();

    expect(result.status).not.toBe(0);
    expect(repository.git('diff', '--cached')).toBe(stagedBefore);
    expect(repository.read('answer.ts')).toBe(UNFORMATTED);
    expect(repository.pnpmCalls()).toEqual([BIOME_CHECK]);
  });

  it('passes a clean staged file with one read-only Biome check, never lint-staged', () => {
    const repository = createRepository();
    repository.write('answer.ts', 'export const answer = 2;\n');
    repository.git('add', 'answer.ts');

    const result = repository.runHook();

    expect(result.status).toBe(0);
    expect(repository.pnpmCalls()).toEqual([BIOME_CHECK]);
  });

  it('leaves edits another process makes during the hook unstaged', () => {
    const repository = createRepository();
    repository.write('answer.ts', 'export const answer = 2;\n');
    repository.git('add', 'answer.ts');
    const stagedBefore = repository.git('diff', '--cached');
    repository.duringHook(
      [
        `printf 'export const answer = 4;\\n' > answer.ts`,
        `printf 'another session\\n' >> notes.md`,
        '',
      ].join('\n'),
    );

    const result = repository.runHook();

    expect(result.status).toBe(0);
    expect(repository.git('diff', '--cached')).toBe(stagedBefore);
    expect(repository.git('diff', '--name-only').split('\n').sort()).toEqual([
      '',
      'answer.ts',
      'notes.md',
    ]);
  });
});
