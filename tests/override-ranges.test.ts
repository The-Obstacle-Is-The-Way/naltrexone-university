import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { intersects, ltr, satisfies, valid } from 'semver';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

type Versions = Record<string, string>;
type Consumer = {
  name?: string;
  version?: string;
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

function packageSelector(key: string) {
  // A leading @ belongs to a scoped package name.
  const at = key.lastIndexOf('@');
  return at > 0
    ? { name: key.slice(0, at), selector: key.slice(at + 1) }
    : { name: key, selector: undefined };
}

function parseOverride([key, pin]: [string, string]) {
  // pnpm 11's parsePkgAndParentSelector skips comparators such as @>=8.
  const separator = key.search(/(?<=[^ |@])>/);
  return {
    parent:
      separator < 0 ? undefined : packageSelector(key.slice(0, separator)),
    target: packageSelector(key.slice(separator + 1)),
    pin,
  };
}

type Override = ReturnType<typeof parseOverride>;

function matchingOverride(rules: Override[], name: string, range: string) {
  const candidates = rules.filter(
    ({ target }) =>
      target.name === name &&
      (!target.selector || intersects(target.selector, range)),
  );
  // Mirror pnpm 11.3.0's pickMostSpecificVersionOverride on Node 24.
  // Its comparator returns the same sign in both directions. Sorting the
  // whole list matters: a running winner can skip a disjoint middle rule.
  return candidates.sort((a, b) =>
    intersects(a.target.selector ?? '', b.target.selector ?? '') ? -1 : 1,
  )[0];
}

function belowRange(overrides: Versions, consumers: Consumer[]): string[] {
  const findings: string[] = [];
  const rules = Object.entries(overrides).map(parseOverride);
  const general = rules.filter(({ parent }) => !parent);
  for (const consumer of consumers) {
    const scoped = rules.filter(
      ({ parent }) =>
        parent &&
        parent.name === consumer.name &&
        (!parent.selector ||
          satisfies(consumer.version ?? '', parent.selector)),
    );
    for (const field of dependencyFields) {
      for (const [name, range] of Object.entries(consumer[field] ?? {})) {
        // pnpm checks parent overrides first, including range overrides.
        const rule =
          matchingOverride(scoped, name, range) ??
          matchingOverride(general, name, range);
        if (!rule || !valid(rule.pin)) continue;
        if (pinIsBelow(rule.pin, range, rule.target.selector)) {
          const source = `${consumer.name ?? 'workspace'}@${consumer.version ?? 'root'}`;
          findings.push(
            `${name}@${rule.pin} is below ${source} ${field} ${name}@${range}`,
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

  it('checks a scoped dependency only for its named parent', () => {
    const walker = {
      name: '@example/walker',
      version: '1.0.0',
      dependencies: { '@types/estree': '^1.0.10' },
    };
    expect(
      belowRange({ '@example/walker>@types/estree': '1.0.9' }, [
        walker,
        { ...walker, name: 'other' },
      ]),
    ).toEqual([
      '@types/estree@1.0.9 is below @example/walker@1.0.0 dependencies @types/estree@^1.0.10',
    ]);
  });

  it('matches both the parent version and the dependency major', () => {
    const postcss = {
      name: 'postcss',
      version: '8.5.34',
      dependencies: { 'source-map-js': '^1.2.4' },
    };
    expect(
      belowRange({ 'postcss@>=8>source-map-js@1': '1.2.2' }, [
        postcss,
        { ...postcss, version: '7.0.0' },
        { ...postcss, dependencies: { 'source-map-js': '^2.0.0' } },
      ]),
    ).toEqual([
      'source-map-js@1.2.2 is below postcss@8.5.34 dependencies source-map-js@^1.2.4',
    ]);
  });

  it('gives a matching parent override precedence over a general pin', () => {
    expect(
      belowRange({ sharp: '0.35.5', 'next@16>sharp': '0.35.6' }, [
        next,
        { ...next, name: 'other' },
      ]),
    ).toEqual([
      'sharp@0.35.5 is below other@16.5.1 optionalDependencies sharp@^0.35.6',
    ]);
  });

  it('uses the later pin for overlapping selectors at the same scope', () => {
    expect(
      belowRange({ sharp: '0.35.6', 'sharp@0': '0.35.5' }, [next]),
    ).toEqual([
      'sharp@0.35.5 is below next@16.5.1 optionalDependencies sharp@^0.35.6',
    ]);
    expect(
      belowRange({ 'sharp@0': '0.35.5', sharp: '0.35.6' }, [next]),
    ).toEqual([]);
  });

  it('keeps the first disjoint line when a consumer allows both', () => {
    const consumer = {
      name: 'example',
      version: '1.0.0',
      dependencies: { nanoid: '^3.3.20 || ^4.0.0' },
    };
    expect(
      belowRange({ 'nanoid@3': '3.3.19', 'nanoid@4': '4.0.0' }, [consumer]),
    ).toEqual([
      'nanoid@3.3.19 is below example@1.0.0 dependencies nanoid@^3.3.20 || ^4.0.0',
    ]);
  });

  it('matches pnpm when the third selector overlaps only the first', () => {
    const consumer = {
      name: 'example',
      version: '1.0.0',
      dependencies: { nanoid: '^3.3.20 || ^4.0.0' },
    };
    const overrides = {
      'nanoid@3': '3.3.19',
      'nanoid@4': '4.0.0',
      'nanoid@^3.3.0': '3.3.20',
    };
    expect(belowRange(overrides, [consumer])).toEqual([
      'nanoid@3.3.19 is below example@1.0.0 dependencies nanoid@^3.3.20 || ^4.0.0',
    ]);
  });

  it('checks the workspace pins against installed consumers', () => {
    const { overrides } = parse(readFileSync('pnpm-workspace.yaml', 'utf8'));
    const consumers = installedConsumers();
    // Catch an empty or shallow scan, including a missing transitive package.
    expect(consumers.map(({ name }) => name)).toContain('postcss');
    expect(belowRange(overrides, consumers)).toEqual([]);
  });
});
