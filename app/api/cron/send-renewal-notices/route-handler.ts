import { NextResponse } from 'next/server';
import { authorizeCronRequest } from '@/app/api/cron/authorize-cron-request';
import { refuseRateLimitedRequest } from '@/lib/rate-limit-refusal';
import type { SendDueRenewalNoticesJobResult } from '@/src/adapters/jobs/send-due-renewal-notices';
import {
  HTTP_INTERNAL_SERVER_ERROR,
  HTTP_OK,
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

    const rateLimitRefusal = await refuseRateLimitedRequest({
      createRateLimiter: () => dependencies.createRateLimiter(),
      key: 'cron:send-renewal-notices',
      policy: CRON_SEND_RENEWAL_NOTICES_RATE_LIMIT,
      logger: dependencies.logger,
      logMessage: 'Renewal notice cron rate limiter failed',
      logContext: { route: ROUTE },
    });
    if (rateLimitRefusal) return rateLimitRefusal;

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
