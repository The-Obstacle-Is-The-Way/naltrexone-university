import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  e2eDatabaseTargetRefusal,
  e2eServerTargetRefusal,
} from './local-e2e-target';

const LOCAL_DATABASE_URL =
  'postgresql://postgres:postgres@127.0.0.1:55432/addiction_boards_test';
const REMOTE_DATABASE_URL = 'postgresql://app:hunter2@ep-example.neon.tech/app';

describe('the E2E database target (BUG-360)', () => {
  it.each([
    'postgresql://postgres:postgres@localhost:5432/test',
    'postgresql://postgres:postgres@127.0.0.1:55432/test',
    'postgresql://postgres:postgres@[::1]:5432/test',
    'postgres://user:p%40ss%2Cword@localhost/test?sslmode=disable',
  ])('accepts the loopback database %s', (databaseUrl) => {
    expect(e2eDatabaseTargetRefusal(databaseUrl)).toBeNull();
  });

  it.each([
    ['a remote database', REMOTE_DATABASE_URL, /non-local host "ep-example/],
    // postgres.js can read a second host where URL sees a fragment or user info.
    [
      'a fragment after the host',
      'postgres://localhost#one,db.invalid',
      /not a valid/,
    ],
    [
      'ambiguous user info',
      'postgres://user:hunter2@one,db.invalid@localhost/test',
      /not a valid/,
    ],
    ['a non-Postgres address', 'https://localhost/test', /not a valid/],
    ['a value that is not a URL', 'hunter2 not a url', /not a valid URL/],
    ['a missing value', undefined, /DATABASE_URL is not set/],
    ['a blank value', '  ', /DATABASE_URL is not set/],
  ])('refuses %s without echoing it', (_case, databaseUrl, reason) => {
    const refusal = e2eDatabaseTargetRefusal(databaseUrl);

    expect(refusal?.message).toMatch(reason);
    expect(refusal?.fix).toContain('pnpm test:e2e');
    expect(JSON.stringify(refusal)).not.toContain('hunter2');
  });
});

describe('the E2E server target (BUG-360)', () => {
  it.each([undefined, '', 'http://127.0.0.1:3000', 'http://localhost:3100'])(
    'accepts a local database with the app address %j',
    (appUrl) => {
      expect(
        e2eServerTargetRefusal({
          DATABASE_URL: LOCAL_DATABASE_URL,
          NEXT_PUBLIC_APP_URL: appUrl,
        }),
      ).toBeNull();
    },
  );

  it('refuses a remote database', () => {
    expect(
      e2eServerTargetRefusal({ DATABASE_URL: REMOTE_DATABASE_URL })?.message,
    ).toMatch(/DATABASE_URL targets the non-local host/);
  });

  // The app address is where Playwright sends the suite.
  it.each([
    [
      'https://addictionboards.com',
      /NEXT_PUBLIC_APP_URL targets the non-local/,
    ],
    ['addictionboards', /NEXT_PUBLIC_APP_URL is not a valid URL/],
  ])('refuses the app address %s', (appUrl, reason) => {
    expect(
      e2eServerTargetRefusal({
        DATABASE_URL: LOCAL_DATABASE_URL,
        NEXT_PUBLIC_APP_URL: appUrl,
      })?.message,
    ).toMatch(reason);
  });
});

// Playwright waits for the success line before it can probe the app.
describe('check-local-e2e-target', () => {
  function runCheck(databaseUrl: string) {
    return spawnSync(
      process.execPath,
      ['--import', 'tsx', 'scripts/test-lanes/check-local-e2e-target.ts'],
      {
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          NODE_ENV: 'test',
          DATABASE_URL: databaseUrl,
          ALLOW_NON_LOCAL_DATABASE_URL: 'true',
        },
      },
    );
  }

  it('signals readiness only after checking the local target', () => {
    const result = runCheck(LOCAL_DATABASE_URL);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe('E2E target is local');
    expect(result.stderr).toBe('');
  });

  it('fails a remote target even with the retired opt-in set', () => {
    const result = runCheck(REMOTE_DATABASE_URL);

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('non-local host "ep-example.neon.tech"');
    expect(result.stderr).not.toContain('hunter2');
  });
});
