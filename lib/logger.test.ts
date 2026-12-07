import { globSync, readFileSync, statSync } from 'node:fs';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHealthHandler } from '@/app/api/health/handler';
import { handleError } from '@/src/adapters/controllers/action-result';
import { FakeRateLimiter } from '@/src/application/test-helpers/fakes';
import { createSerializedLogger } from '@/tests/shared/serialized-logger';

vi.mock('server-only', () => ({}));

// Names the secret pattern matches that hold no secret. CLERK_JWT_KEY is the
// public half of Clerk's signing key, which Clerk publishes (proxy.ts).
const PUBLIC_ENV_NAMES = ['CLERK_JWT_KEY'];

async function importLogger() {
  vi.resetModules();
  return import('@/lib/logger');
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('logger', () => {
  it('serializes safe diagnostics for real Drizzle failures through err and error seams', async () => {
    const sentinelEmail = 'projector-sentinel@example.com';
    const sqlText = 'insert into users (email) values ($1)';
    const rawCauseMessage = 'duplicate key value violates unique constraint';
    const rawCauseDetail = `Key (email)=(${sentinelEmail}) already exists`;
    const postgresError = Object.assign(new Error(rawCauseMessage), {
      code: '23505',
      constraint: 'users_email_uq',
      detail: rawCauseDetail,
    });
    const drizzleError = new DrizzleQueryError(
      sqlText,
      [sentinelEmail],
      postgresError,
    );
    const { lines, logger } = createSerializedLogger();

    handleError(drizzleError, { logger });
    const { POST } = createHealthHandler({
      db: {
        execute: async () => {
          throw drizzleError;
        },
      },
      logger,
      rateLimiter: new FakeRateLimiter(),
    });
    await POST(new Request('http://localhost/api/health', { method: 'POST' }));

    expect(lines).toHaveLength(2);
    const serialized = lines.join('');
    expect(serialized).not.toContain(sentinelEmail);
    expect(serialized).not.toContain(sqlText);
    expect(serialized).not.toContain(rawCauseMessage);
    expect(serialized).not.toContain(rawCauseDetail);
    expect(serialized).not.toContain('params:');
    expect(serialized).not.toContain('"params"');
    expect(serialized).not.toContain('"stack"');

    const records = lines.map((line) => JSON.parse(line));
    const diagnostics = {
      name: 'DrizzleQueryError',
      sqlState: '23505',
      constraint: 'users_email_uq',
    };
    expect(records[0]?.err).toEqual(diagnostics);
    expect(records[1]?.error).toEqual(diagnostics);
  });

  // BUG-325: a secret env var attached to a log by mistake must not reach the
  // logs. The list is checked against the env schema, so a new secret has to
  // join it.
  it('names every secret the env schema declares', async () => {
    const { SECRET_ENV_NAMES } = await importLogger();
    const schemaKeys = [
      ...readFileSync('lib/env.ts', 'utf8').matchAll(
        /^\s+([A-Z][A-Z0-9_]+):/gm,
      ),
    ].map((match) => match[1] ?? '');
    const secrets = schemaKeys.filter(
      (name) =>
        !name.startsWith('NEXT_PUBLIC_') &&
        /SECRET|_KEY$|TOKEN|DATABASE_URL/.test(name),
    );

    expect(secrets.length).toBeGreaterThanOrEqual(10);
    expect(secrets.filter((name) => !SECRET_ENV_NAMES.includes(name))).toEqual(
      [],
    );
  });

  // Some credentials are read outside the schema, such as the E2E sign-in
  // password, so every process.env read in the source is checked too, the
  // root files included: the server's Sentry DSN is read only in
  // instrumentation.ts (DEBT-526).
  it('names every secret the source reads from process.env', async () => {
    const { SECRET_ENV_NAMES } = await importLogger();
    const read = new Set(
      [
        ...globSync('*.{ts,tsx,mts}'),
        ...['app', 'lib', 'src', 'tests', 'scripts'].flatMap((root) =>
          globSync(`${root}/**/*.{ts,tsx,mts}`),
        ),
      ]
        .filter((file) => statSync(file).isFile())
        .flatMap((file) => [
          ...readFileSync(file, 'utf8').matchAll(
            /process\.env\.([A-Z][A-Z0-9_]+)/g,
          ),
        ])
        .map((match) => match[1] ?? ''),
    );
    const secrets = [...read].filter(
      (name) =>
        !name.startsWith('NEXT_PUBLIC_') &&
        !name.startsWith('ALLOW_') &&
        !PUBLIC_ENV_NAMES.includes(name) &&
        /SECRET|PASSWORD|_KEY$|TOKEN|DATABASE_URL|DSN/.test(name),
    );

    expect(secrets.filter((name) => !SECRET_ENV_NAMES.includes(name))).toEqual(
      [],
    );
  });

  it('removes a secret logged at the top level or one level down', async () => {
    vi.stubEnv('LOG_LEVEL', 'info');
    const output = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true);
    try {
      const { logger } = await importLogger();
      logger.info(
        {
          CRON_SECRET: 'secret-top',
          SENTRY_DSN: 'private-dsn-top',
          env: { DATABASE_URL: 'secret-env', SENTRY_DSN: 'private-dsn-nested' },
          config: { STRIPE_SECRET_KEY: 'secret-nested' },
          kept: 'visible',
        },
        'attached by mistake',
      );

      expect(output).toHaveBeenCalledOnce();
      const record = JSON.parse(String(output.mock.calls[0]?.[0]));
      expect(record).toMatchObject({
        kept: 'visible',
        msg: 'attached by mistake',
      });
      expect(record).not.toHaveProperty('CRON_SECRET');
      expect(record).not.toHaveProperty('SENTRY_DSN');
      expect(record.env).toEqual({});
      expect(record.config).toEqual({});
    } finally {
      output.mockRestore();
    }
  });

  it('uses LOG_LEVEL when provided', async () => {
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('LOG_LEVEL', 'warn');

    const { logger } = await importLogger();

    expect(logger.level).toBe('warn');
  });

  it('defaults to silent in test environment when LOG_LEVEL is unset', async () => {
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('LOG_LEVEL', '');

    const { logger } = await importLogger();

    expect(logger.level).toBe('silent');
  });

  it('defaults to info in production when LOG_LEVEL is unset', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('LOG_LEVEL', '');

    const { logger } = await importLogger();

    expect(logger.level).toBe('info');
  });

  it('defaults to debug in Vercel preview when LOG_LEVEL is unset', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('LOG_LEVEL', '');

    const { logger } = await importLogger();

    expect(logger.level).toBe('debug');
  });

  it('defaults to info in Vercel production when LOG_LEVEL is unset', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('LOG_LEVEL', '');

    const { logger } = await importLogger();

    expect(logger.level).toBe('info');
  });

  it('defaults to debug in development when LOG_LEVEL is unset', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('LOG_LEVEL', '');

    const { logger } = await importLogger();

    expect(logger.level).toBe('debug');
  });
});
