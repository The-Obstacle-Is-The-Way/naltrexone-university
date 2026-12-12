import { describe, expect, it } from 'vitest';
import type { RateLimiter } from '@/src/application/ports/gateways';
import {
  FakeLogger,
  FakeRateLimiter,
} from '@/src/application/test-helpers/fakes';
import { refuseRateLimitedRequest } from './rate-limit-refusal';

const POLICY = { limit: 5, windowMs: 60_000 } as const;

function refuse(input: {
  createRateLimiter: () => RateLimiter;
  logContext?: Record<string, unknown>;
  body?: Record<string, unknown>;
}) {
  const logger = new FakeLogger();
  const response = refuseRateLimitedRequest({
    createRateLimiter: input.createRateLimiter,
    key: 'example:198.51.100.9',
    policy: POLICY,
    logger,
    logMessage: 'Example rate limiter failed',
    ...(input.logContext ? { logContext: input.logContext } : {}),
    ...(input.body ? { body: input.body } : {}),
  });
  return { response, logger };
}

describe('refuseRateLimitedRequest', () => {
  it('admits a request inside the limit, counting it under the key and policy', async () => {
    const rateLimiter = new FakeRateLimiter();
    const { response, logger } = refuse({
      createRateLimiter: () => rateLimiter,
    });

    await expect(response).resolves.toBeNull();
    expect(rateLimiter.inputs).toEqual([
      { key: 'example:198.51.100.9', limit: 5, windowMs: 60_000 },
    ]);
    expect(logger.errorCalls).toEqual([]);
  });

  it('answers 429 with the retry headers when the limit is spent', async () => {
    const rateLimiter = new FakeRateLimiter({
      success: false,
      limit: 5,
      remaining: 0,
      retryAfterSeconds: 42,
    });
    const { response, logger } = refuse({
      createRateLimiter: () => rateLimiter,
    });

    const res = await response;
    expect(res?.status).toBe(429);
    expect(res?.headers.get('Retry-After')).toBe('42');
    expect(res?.headers.get('X-RateLimit-Limit')).toBe('5');
    expect(res?.headers.get('X-RateLimit-Remaining')).toBe('0');
    await expect(res?.json()).resolves.toEqual({ error: 'Too many requests' });
    expect(logger.errorCalls).toEqual([]);
  });

  it('answers 503 and logs the projected error when the limiter fails', async () => {
    const rateLimiter = new FakeRateLimiter(
      new Error('private database detail'),
    );
    const { response, logger } = refuse({
      createRateLimiter: () => rateLimiter,
      logContext: { route: '/api/example' },
    });

    const res = await response;
    expect(res?.status).toBe(503);
    await expect(res?.json()).resolves.toEqual({
      error: 'Rate limiter unavailable',
    });
    expect(logger.errorCalls).toEqual([
      {
        context: {
          route: '/api/example',
          error: expect.objectContaining({ name: 'Error' }),
        },
        msg: 'Example rate limiter failed',
      },
    ]);
    expect(JSON.stringify(logger.errorCalls)).not.toContain(
      'private database detail',
    );
  });

  it('answers 503 and logs when the limiter cannot be created', async () => {
    const { response, logger } = refuse({
      createRateLimiter: () => {
        throw new Error('no database connection');
      },
    });

    const res = await response;
    expect(res?.status).toBe(503);
    await expect(res?.json()).resolves.toEqual({
      error: 'Rate limiter unavailable',
    });
    expect(logger.errorCalls).toEqual([
      {
        context: { error: expect.objectContaining({ name: 'Error' }) },
        msg: 'Example rate limiter failed',
      },
    ]);
  });

  it("adds the route's own fields to both refusal bodies", async () => {
    const spent = new FakeRateLimiter({
      success: false,
      limit: 5,
      remaining: 0,
      retryAfterSeconds: 1,
    });
    const limited = await refuse({
      createRateLimiter: () => spent,
      body: { ok: false },
    }).response;
    const unavailable = await refuse({
      createRateLimiter: () => {
        throw new Error('down');
      },
      body: { ok: false },
    }).response;

    await expect(limited?.json()).resolves.toEqual({
      ok: false,
      error: 'Too many requests',
    });
    await expect(unavailable?.json()).resolves.toEqual({
      ok: false,
      error: 'Rate limiter unavailable',
    });
  });
});
