import { type SQLWrapper, sql } from 'drizzle-orm';
import { NextResponse } from 'next/server';
import { refuseRateLimitedRequest } from '@/lib/rate-limit-refusal';
import { getClientIp } from '@/lib/request-ip';
import { HTTP_INTERNAL_SERVER_ERROR } from '@/src/adapters/shared/http-status';
import { HEALTH_CHECK_RATE_LIMIT } from '@/src/adapters/shared/rate-limits';
import { projectSafeErrorDiagnostics } from '@/src/adapters/shared/safe-error-diagnostics';
import type { RateLimiter } from '@/src/application/ports/gateways';
import type { Logger } from '@/src/application/ports/logger';

export type HealthHandlerDeps = {
  db: {
    execute: (query: string | SQLWrapper) => unknown;
  };
  logger: Logger;
  rateLimiter: RateLimiter;
};

async function handleHealthCheck(deps: HealthHandlerDeps, req: Request) {
  const refusal = await refuseRateLimitedRequest({
    createRateLimiter: () => deps.rateLimiter,
    key: `health:${getClientIp(req.headers)}`,
    policy: HEALTH_CHECK_RATE_LIMIT,
    logger: deps.logger,
    logMessage: 'Health check rate limiter failed',
    body: { ok: false },
  });
  if (refusal) return refusal;

  try {
    await deps.db.execute(sql`SELECT 1`);

    return NextResponse.json({
      ok: true,
      db: true,
    });
  } catch (error) {
    deps.logger.error(
      { error: projectSafeErrorDiagnostics(error) },
      'Health check failed',
    );
    return NextResponse.json(
      {
        ok: false,
        error: 'Database connection failed',
      },
      { status: HTTP_INTERNAL_SERVER_ERROR },
    );
  }
}

export function createHealthHandler(deps: HealthHandlerDeps) {
  return {
    // biome-ignore lint/correctness/noComponentHookFactories: the Next.js GET route handler, not a React component.
    GET: (req: Request) => handleHealthCheck(deps, req),
    // biome-ignore lint/correctness/noComponentHookFactories: the Next.js POST route handler, not a React component.
    POST: (req: Request) => handleHealthCheck(deps, req),
  };
}
