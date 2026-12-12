import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FakeLogger } from '@/src/application/test-helpers/fakes';
import { authorizeCronRequest } from './authorize-cron-request';

const ROUTE = '/api/cron/example';

function authorize(input: {
  authorization: string | undefined;
  cronSecret?: string | undefined;
}) {
  const logger = new FakeLogger();
  const response = authorizeCronRequest({
    req: new Request(`http://localhost${ROUTE}`, {
      headers:
        input.authorization === undefined
          ? {}
          : { authorization: input.authorization },
    }),
    route: ROUTE,
    cronSecret: 'cronSecret' in input ? input.cronSecret : 'test-secret',
    logger,
  });
  return { response, logger };
}

describe('authorizeCronRequest', () => {
  it('lets a request with the secret as its bearer token run, and logs nothing', () => {
    const { response, logger } = authorize({
      authorization: 'Bearer test-secret',
    });

    expect(response).toBeNull();
    expect(logger.warnCalls).toEqual([]);
    expect(logger.errorCalls).toEqual([]);
  });

  it.each([
    {
      label: 'no authorization header',
      authorization: undefined,
      reason: 'missing_authorization_header',
    },
    {
      label: 'a scheme with no token separator',
      authorization: 'Bearer',
      reason: 'malformed_authorization_header',
    },
    {
      label: 'another scheme',
      authorization: 'Basic test-secret',
      reason: 'malformed_authorization_header',
    },
    {
      label: 'a lowercase scheme',
      authorization: 'bearer test-secret',
      reason: 'malformed_authorization_header',
    },
    {
      label: 'a wrong token of the same length',
      authorization: 'Bearer test-secreT',
      reason: 'invalid_token',
    },
    {
      label: 'a wrong token of another length',
      authorization: 'Bearer x',
      reason: 'invalid_token',
    },
    {
      label: 'text after the secret',
      authorization: 'Bearer test-secret extra',
      reason: 'invalid_token',
    },
    {
      label: 'a second space before the secret',
      authorization: 'Bearer  test-secret',
      reason: 'invalid_token',
    },
  ])(
    'refuses $label with 401 and warns with the route and reason',
    async ({ authorization, reason }) => {
      const { response, logger } = authorize({ authorization });

      expect(response?.status).toBe(401);
      await expect(response?.json()).resolves.toEqual({
        error: 'Unauthorized',
      });
      expect(logger.warnCalls).toEqual([
        { context: { route: ROUTE, reason }, msg: 'Unauthorized cron request' },
      ]);
      expect(logger.errorCalls).toEqual([]);
    },
  );

  it.each([
    ['unset', undefined],
    ['empty', ''],
  ])(
    'refuses every token while CRON_SECRET is %s, and says so only in the log',
    async (_label, cronSecret) => {
      const { response, logger } = authorize({
        authorization: 'Bearer test-secret',
        cronSecret,
      });

      expect(response?.status).toBe(401);
      await expect(response?.json()).resolves.toEqual({
        error: 'Unauthorized',
      });
      expect(logger.warnCalls).toEqual([]);
      expect(logger.errorCalls).toEqual([
        { context: { route: ROUTE }, msg: 'CRON_SECRET is not configured' },
      ]);
    },
  );

  it('refuses a secret that cannot travel in a header, even when the token matches it', async () => {
    const { response, logger } = authorize({
      authorization: 'Bearer secret with spaces',
      cronSecret: 'secret with spaces',
    });

    expect(response?.status).toBe(401);
    await expect(response?.json()).resolves.toEqual({ error: 'Unauthorized' });
    expect(logger.errorCalls).toEqual([
      { context: { route: ROUTE }, msg: 'CRON_SECRET is not header-safe' },
    ]);
  });

  it('reports a missing header before it reads the secret', () => {
    const { logger } = authorize({
      authorization: undefined,
      cronSecret: undefined,
    });

    expect(logger.warnCalls).toEqual([
      {
        context: { route: ROUTE, reason: 'missing_authorization_header' },
        msg: 'Unauthorized cron request',
      },
    ]);
    expect(logger.errorCalls).toEqual([]);
  });

  it('pins the bearer comparison to equal-length hashes and timingSafeEqual', () => {
    const source = readFileSync(
      new URL('./authorize-cron-request.ts', import.meta.url),
      'utf8',
    );

    expect(source).toContain("createHash('sha256').update(token).digest()");
    expect(source).toContain("createHash('sha256').update(secret).digest()");
    expect(source).toContain('timingSafeEqual(tokenHash, secretHash)');
  });
});
