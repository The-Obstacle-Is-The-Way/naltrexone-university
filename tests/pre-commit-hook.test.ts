import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

// DEBT-514: sessions share clones, so a pre-commit hook that writes or stages
// anything can put another session's edit into a commit. The hook must only
// read: refuse a staged path whose working copy differs, then check the staged
// paths with Biome. Each case runs the real hook in a disposable repository.
// `biome` is a script that records its arguments, runs any edit the case
// makes "during the hook", then runs the real Biome. `pnpm` records its
// arguments and fails, because `pnpm exec` can run an install that rewrites
// the lockfile.

const ROOT = process.cwd();
const HOOK = path.join(ROOT, '.husky', 'pre-commit');
const REAL_BIOME = path.join(ROOT, 'node_modules', '.bin', 'biome');
const REAL_GIT = spawnSync('sh', ['-c', 'command -v git'], {
  encoding: 'utf8',
}).stdout.trim();
const BIOME_CHECK = 'biome check --staged --no-errors-on-unmatched';
const GIT_FAILURE = 128;

const FORMATTED = 'export const answer = 1;\n';
const UNFORMATTED = 'export const answer  =  1\n';

type HookResult = { status: number | null; stderr: string };

type Repository = {
  git: (...args: string[]) => string;
  write: (file: string, text: string) => void;
  read: (file: string) => string;
  touch: (file: string) => void;
  index: () => Buffer;
  runHook: (options?: { gitStatusFails?: boolean }) => HookResult;
  calls: () => string[];
  duringHook: (script: string) => void;
};

let directories: string[] = [];

afterEach(() => {
  for (const directory of directories) {
    rmSync(directory, { recursive: true, force: true });
  }
  directories = [];
});

function writeScript(file: string, lines: string[]) {
  writeFileSync(file, [...lines, ''].join('\n'));
  chmodSync(file, 0o755);
}

function createRepository(): Repository {
  const home = mkdtempSync(path.join(tmpdir(), 'pre-commit-hook-'));
  directories.push(home);
  const directory = path.join(home, 'repo');
  const bin = path.join(home, 'bin');
  const failingGitBin = path.join(home, 'failing-git');
  const callsLog = path.join(home, 'calls.log');
  const duringHookScript = path.join(home, 'during-hook.sh');
  for (const folder of [directory, bin, failingGitBin]) mkdirSync(folder);

  writeScript(path.join(bin, 'biome'), [
    '#!/bin/sh',
    `printf 'biome %s\\n' "$*" >> '${callsLog}'`,
    `[ -f '${duringHookScript}' ] && sh '${duringHookScript}'`,
    `exec '${REAL_BIOME}' "$@"`,
  ]);
  writeScript(path.join(bin, 'pnpm'), [
    '#!/bin/sh',
    `printf 'pnpm %s\\n' "$*" >> '${callsLog}'`,
    'exit 1',
  ]);
  writeScript(path.join(failingGitBin, 'git'), [
    '#!/bin/sh',
    'for argument in "$@"; do',
    `  [ "$argument" = status ] && exit ${GIT_FAILURE}`,
    'done',
    `exec '${REAL_GIT}' "$@"`,
  ]);

  // Inherited GIT_* variables (set inside git hooks) would redirect these
  // commands to the enclosing repository, so the child environment drops them.
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of Object.keys(env)) {
    if (name.startsWith('GIT_')) delete env[name];
  }
  Object.assign(env, {
    HOME: home,
    PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
    GIT_CONFIG_GLOBAL: path.join(home, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.com',
    GIT_COMMITTER_NAME: 'Fixture',
    GIT_COMMITTER_EMAIL: 'fixture@example.com',
  });

  const git = (...args: string[]) => {
    const result = spawnSync(REAL_GIT, args, {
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
    git,
    write: (file, text) => writeFileSync(path.join(directory, file), text),
    read: (file) => readFileSync(path.join(directory, file), 'utf8'),
    touch: (file) => {
      const later = new Date(Date.now() + 60_000);
      utimesSync(path.join(directory, file), later, later);
    },
    index: () => readFileSync(path.join(directory, '.git', 'index')),
    runHook: ({ gitStatusFails = false } = {}) => {
      // Husky 9 runs each hook as `sh -e <hook>` from the repository root.
      const result = spawnSync('sh', ['-e', HOOK], {
        cwd: directory,
        env: gitStatusFails
          ? { ...env, PATH: `${failingGitBin}${path.delimiter}${env.PATH}` }
          : env,
        encoding: 'utf8',
      });
      return { status: result.status, stderr: result.stderr };
    },
    calls: () =>
      existsSync(callsLog)
        ? readFileSync(callsLog, 'utf8').split('\n').filter(Boolean)
        : [],
    duringHook: (script) => writeFileSync(duringHookScript, script),
  };
}

describe('pre-commit hook (DEBT-514)', () => {
  it.each([
    {
      change: 'modified, then edited again',
      path: 'answer.ts',
      arrange: (repository: Repository) => {
        repository.write('answer.ts', 'export const answer = 2;\n');
        repository.git('add', 'answer.ts');
        repository.write('answer.ts', 'export const answer = 3;\n');
      },
    },
    {
      change: 'added, then edited',
      path: 'added.ts',
      arrange: (repository: Repository) => {
        repository.write('added.ts', 'export const added = 1;\n');
        repository.git('add', 'added.ts');
        repository.write('added.ts', 'export const added = 2;\n');
      },
    },
    {
      change: 'renamed, then edited',
      path: 'renamed.ts',
      arrange: (repository: Repository) => {
        repository.git('mv', 'answer.ts', 'renamed.ts');
        repository.write('renamed.ts', 'export const answer = 2;\n');
      },
    },
  ])(
    'refuses a staged path $change, before Biome runs',
    ({ path: changedPath, arrange }) => {
      const repository = createRepository();
      arrange(repository);

      const result = repository.runHook();

      expect(result.status).toBe(1);
      expect(result.stderr).toContain(changedPath);
      expect(repository.calls()).toEqual([]);
    },
  );

  it('fails without running Biome when git cannot read the staged state', () => {
    const repository = createRepository();
    repository.write('answer.ts', 'export const answer = 2;\n');
    repository.git('add', 'answer.ts');

    const result = repository.runHook({ gitStatusFails: true });

    expect(result.status).toBe(GIT_FAILURE);
    expect(repository.calls()).toEqual([]);
  });

  it('fails on a Biome error in a staged file and changes neither the index nor the file', () => {
    const repository = createRepository();
    repository.write('answer.ts', UNFORMATTED);
    repository.git('add', 'answer.ts');
    const indexBefore = repository.index();

    const result = repository.runHook();

    expect(result.status).toBe(1);
    expect(repository.index().equals(indexBefore)).toBe(true);
    expect(repository.read('answer.ts')).toBe(UNFORMATTED);
    expect(repository.calls()).toEqual([BIOME_CHECK]);
  });

  it('passes a clean staged file beside another unstaged edit, with one Biome check and no index write', () => {
    const repository = createRepository();
    repository.write('answer.ts', 'export const answer = 2;\n');
    repository.git('add', 'answer.ts');
    repository.write('notes.md', 'another session\n');
    // A newer timestamp on an unchanged file makes a plain `git status`
    // refresh and rewrite the index.
    repository.touch('biome.json');
    const indexBefore = repository.index();

    const result = repository.runHook();

    expect(result.status).toBe(0);
    expect(repository.index().equals(indexBefore)).toBe(true);
    expect(repository.calls()).toEqual([BIOME_CHECK]);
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
    expect(
      repository.git('diff', '--name-only').split('\n').filter(Boolean).sort(),
    ).toEqual(['answer.ts', 'notes.md']);
  });
});
