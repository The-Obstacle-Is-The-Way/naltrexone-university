import { NextResponse } from 'next/server';
import {
  HTTP_SERVICE_UNAVAILABLE,
  HTTP_TOO_MANY_REQUESTS,
} from '@/src/adapters/shared/http-status';
import { projectSafeErrorDiagnostics } from '@/src/adapters/shared/safe-error-diagnostics';
import type {
  RateLimiter,
  RateLimitInput,
} from '@/src/application/ports/gateways';
import type { Logger, LoggerContext } from '@/src/application/ports/logger';

export type RateLimitRefusalInput = {
  /**
   * Returns the route's limiter. It is called inside the failure boundary, so
   * a limiter that cannot be created answers 503 like one whose call fails.
   */
  createRateLimiter: () => RateLimiter;
  key: string;
  policy: Pick<RateLimitInput, 'limit' | 'windowMs'>;
  logger: Pick<Logger, 'error'>;
  /** What the route logs, with the projected error, when its limiter fails. */
  logMessage: string;
  logContext?: LoggerContext;
  /** Tells the owner when the limiter fails, where nobody else would. */
  reportFailure?: () => Promise<void>;
  /** The route's own fields for both refusal bodies, such as health's `ok`. */
  body?: Record<string, unknown>;
};

/**
 * The route handlers' one rate-limit refusal (DEBT-528 step 3). Counts the
 * request, and returns the response to answer with, or null when the request
 * is admitted: 429 with the retry headers when the limit is spent, and 503
 * when the limiter fails, since a route that cannot count must not run
 * uncounted. Each route still decides what it checks before calling this.
 */
export async function refuseRateLimitedRequest(
  input: RateLimitRefusalInput,
): Promise<NextResponse | null> {
  try {
    const rate = await input.createRateLimiter().limit({
      key: input.key,
      ...input.policy,
    });
    if (rate.success) return null;

    return NextResponse.json(
      { ...input.body, error: 'Too many requests' },
      {
        status: HTTP_TOO_MANY_REQUESTS,
        headers: {
          'Retry-After': String(rate.retryAfterSeconds),
          'X-RateLimit-Limit': String(rate.limit),
          'X-RateLimit-Remaining': String(rate.remaining),
        },
      },
    );
  } catch (error) {
    input.logger.error(
      { ...input.logContext, error: projectSafeErrorDiagnostics(error) },
      input.logMessage,
    );
    await input.reportFailure?.();
    return NextResponse.json(
      { ...input.body, error: 'Rate limiter unavailable' },
      { status: HTTP_SERVICE_UNAVAILABLE },
    );
  }
}
