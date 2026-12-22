import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('integration setup database prerequisite', () => {
  function runDirectVitest(env: Record<string, string>) {
    const result = spawnSync(
      'pnpm',
      [
        'exec',
        'vitest',
        'run',
        '--config',
        'vitest.integration.config.mts',
        'tests/integration/stripe-checkout-client-contract.integration.test.ts',
        '--reporter=dot',
      ],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: {
          ...process.env,
          CI: '1',
          NO_COLOR: '1',
          RUN_STRIPE_CHECKOUT_CLIENT_CONTRACT: 'false',
          RUN_STRIPE_TRIAL_CLOCK_SMOKE: 'false',
          ...env,
        },
        timeout: 8_000,
      },
    );
    return { ...result, output: `${result.stdout}\n${result.stderr}` };
  }

  it('fails a supported direct Vitest run when DATABASE_URL is empty', () => {
    const { status, output } = runDirectVitest({ DATABASE_URL: '' });

    expect(status).not.toBe(0);
    expect(output).toContain(
      'DATABASE_URL is required to run integration tests',
    );
  });

  it('refuses a remote database before connecting, even with the retired opt-in set (BUG-360)', () => {
    const { status, output } = runDirectVitest({
      DATABASE_URL: 'postgresql://app:hunter2@database.invalid/app',
      ALLOW_NON_LOCAL_DATABASE_URL: 'true',
    });

    expect(status).not.toBe(0);
    expect(output).toContain(
      'Refusing to run integration tests against non-local DATABASE_URL host "database.invalid"',
    );
    expect(output).not.toContain('Cannot connect to test database');
    expect(output).not.toContain('hunter2');
  });

  it('rejects an ambiguous database address before postgres.js can try a second host', () => {
    const { status, output } = runDirectVitest({
      DATABASE_URL: 'postgres://localhost#one,db.invalid',
    });

    expect(status).not.toBe(0);
    expect(output).toContain('Invalid DATABASE_URL for integration tests');
    expect(output).not.toContain('Cannot connect to test database');
  });

  it('does not give direct Vitest an implicit fixed-port database fallback', () => {
    expect(readFileSync('.env.test', 'utf8')).not.toMatch(/^DATABASE_URL=/m);
  });
});
