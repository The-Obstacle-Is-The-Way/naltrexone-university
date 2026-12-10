import { NextResponse } from 'next/server';
import { authorizeCronRequest } from '@/app/api/cron/authorize-cron-request';
import type { SendDueRenewalNoticesJobResult } from '@/src/adapters/jobs/send-due-renewal-notices';
import {
  HTTP_INTERNAL_SERVER_ERROR,
  HTTP_OK,
  HTTP_SERVICE_UNAVAILABLE,
  HTTP_TOO_MANY_REQUESTS,
} from '@/src/adapters/shared/http-status';
import { CRON_SEND_RENEWAL_NOTICES_RATE_LIMIT } from '@/src/adapters/shared/rate-limits';
import { projectSafeErrorDiagnostics } from '@/src/adapters/shared/safe-error-diagnostics';
import type { Logger, RateLimiter } from '@/src/application/ports';

const ROUTE = '/api/cron/send-renewal-notices';

export type RenewalNoticeCronHandlerDependencies = {
  cronSecret: string | undefined;
  logger: Pick<Logger, 'warn' | 'error'>;
  createRateLimiter: () => RateLimiter;
  run: () => Promise<SendDueRenewalNoticesJobResult>;
  /** Runs the job under its cron monitor, which records the run (DEBT-505). */
  monitor: (
    run: () => Promise<SendDueRenewalNoticesJobResult>,
  ) => Promise<SendDueRenewalNoticesJobResult>;
};

export function createRenewalNoticeCronHandler(
  resolveDependencies: () => RenewalNoticeCronHandlerDependencies,
): (req: Request) => Promise<NextResponse> {
  return async (req) => {
    const dependencies = resolveDependencies();
    const refusal = authorizeCronRequest({
      req,
      route: ROUTE,
      cronSecret: dependencies.cronSecret,
      logger: dependencies.logger,
    });
    if (refusal) return refusal;

    try {
      const rate = await dependencies.createRateLimiter().limit({
        key: 'cron:send-renewal-notices',
        ...CRON_SEND_RENEWAL_NOTICES_RATE_LIMIT,
      });
      if (!rate.success) {
        return NextResponse.json(
          { error: 'Too many requests' },
          {
            status: HTTP_TOO_MANY_REQUESTS,
            headers: {
              'Retry-After': String(rate.retryAfterSeconds),
              'X-RateLimit-Limit': String(rate.limit),
              'X-RateLimit-Remaining': String(rate.remaining),
            },
          },
        );
      }
    } catch (error) {
      dependencies.logger.error(
        { route: ROUTE, error: projectSafeErrorDiagnostics(error) },
        'Renewal notice cron rate limiter failed',
      );
      return NextResponse.json(
        { error: 'Rate limiter unavailable' },
        { status: HTTP_SERVICE_UNAVAILABLE },
      );
    }

    try {
      // Only an authorized, admitted request is a run of the job.
      const result = await dependencies.monitor(dependencies.run);
      return NextResponse.json(result, { status: HTTP_OK });
    } catch (error) {
      dependencies.logger.error(
        { route: ROUTE, error: projectSafeErrorDiagnostics(error) },
        'Renewal notice cron failed',
      );
      return NextResponse.json(
        { error: 'Internal error' },
        { status: HTTP_INTERNAL_SERVER_ERROR },
      );
    }
  };
}
