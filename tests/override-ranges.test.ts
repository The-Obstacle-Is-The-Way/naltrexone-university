import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { intersects, ltr, valid } from 'semver';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

type Versions = Record<string, string>;
type Consumer = {
  name: string;
  version: string;
  dependencies?: Versions;
  optionalDependencies?: Versions;
  peerDependencies?: Versions;
  devDependencies?: Versions;
};

// Ask pnpm for the active graph. Old copies can remain in the virtual store,
// and the lockfile's snapshots already have the overrides applied.
function installedConsumers(): Consumer[] {
  const paths = execFileSync(
    'pnpm',
    ['list', '--parseable', '--depth', 'Infinity'],
    {
      encoding: 'utf8',
    },
  )
    .trim()
    .split(/\r?\n/);
  // pnpm also lists optional packages for other platforms without installing them.
  return paths
    .filter((path) => existsSync(path))
    .map((path) => {
      const pkg: Consumer = JSON.parse(
        readFileSync(join(path, 'package.json'), 'utf8'),
      );
      return path === process.cwd()
        ? {
            ...pkg,
            name: 'workspace',
            version: 'root',
            dependencies: { ...pkg.devDependencies, ...pkg.dependencies },
          }
        : pkg;
    });
}

const dependencyFields = [
  'dependencies',
  'optionalDependencies',
  'peerDependencies',
] as const;

// A reviewed pin above the range (qs) is intentional. Compare against
// every alternative on the selected line, ignoring unrelated majors.
function pinIsBelow(pin: string, range: string, selector?: string) {
  const alternatives = range
    .split('||')
    .filter((part) => !selector || intersects(selector, part));
  return (
    alternatives.length > 0 && alternatives.every((part) => ltr(pin, part))
  );
}

function belowRange(overrides: Versions, consumers: Consumer[]): string[] {
  const findings: string[] = [];
  for (const [key, pin] of Object.entries(overrides)) {
    if (!valid(pin)) continue; // Range overrides such as esbuild are not pins.
    // The leading @ in a scoped package name is part of the name.
    const at = key.lastIndexOf('@');
    const name = at > 0 ? key.slice(0, at) : key;
    const selector = at > 0 ? key.slice(at + 1) : undefined;
    for (const consumer of consumers) {
      for (const field of dependencyFields) {
        const range = consumer[field]?.[name];
        if (range !== undefined && pinIsBelow(pin, range, selector)) {
          findings.push(
            `${name}@${pin} is below ${consumer.name}@${consumer.version} ${field} ${name}@${range}`,
          );
        }
      }
    }
  }
  return findings;
}

describe('exact pnpm overrides (DEBT-546)', () => {
  const next = {
    name: 'next',
    version: '16.5.1',
    optionalDependencies: { sharp: '^0.35.6' },
  };

  it('reports a pin below a declared optional dependency', () => {
    expect(belowRange({ sharp: '0.35.5' }, [next])).toEqual([
      'sharp@0.35.5 is below next@16.5.1 optionalDependencies sharp@^0.35.6',
    ]);
    expect(belowRange({ sharp: '0.35.6' }, [next])).toEqual([]);
  });

  it('allows an intentional higher pin and leaves range overrides alone', () => {
    const client = {
      name: 'typed-rest-client',
      version: '2.3.1',
      dependencies: { qs: '6.15.1' },
    };
    expect(
      belowRange({ qs: '6.16.1', sharp: '>=0.35.5' }, [client, next]),
    ).toEqual([]);
  });

  it('checks only the selected major, including scoped names', () => {
    const overrides = { 'nanoid@3': '3.3.19', '@example/lib@5': '5.0.1' };
    const consumer = {
      name: 'example',
      version: '1.0.0',
      dependencies: { nanoid: '^3.3.20', '@example/lib': '~5.0.2' },
    };
    expect(belowRange(overrides, [consumer])).toEqual([
      'nanoid@3.3.19 is below example@1.0.0 dependencies nanoid@^3.3.20',
      '@example/lib@5.0.1 is below example@1.0.0 dependencies @example/lib@~5.0.2',
    ]);
    expect(
      belowRange(overrides, [
        {
          ...consumer,
          dependencies: { nanoid: '^4.0.0', '@example/lib': '6.x' },
        },
      ]),
    ).toEqual([]);
  });

  it('compares the selected line even when a consumer also accepts an older major', () => {
    const consumer = {
      name: 'example',
      version: '1.0.0',
      dependencies: { 'brace-expansion': '^4.0.0 || ^5.0.12' },
    };
    expect(
      belowRange({ 'brace-expansion@5': '5.0.11' }, [consumer]),
    ).toHaveLength(1);
    expect(belowRange({ 'brace-expansion@5': '5.0.12' }, [consumer])).toEqual(
      [],
    );
  });

  it('checks the workspace pins against installed consumers', () => {
    const { overrides } = parse(readFileSync('pnpm-workspace.yaml', 'utf8'));
    const consumers = installedConsumers();
    // Catch an empty or shallow scan, including a missing transitive package.
    expect(consumers.map(({ name }) => name)).toContain('postcss');
    expect(belowRange(overrides, consumers)).toEqual([]);
  });
});
