import { NextResponse } from 'next/server';
import { refuseRateLimitedRequest } from '@/lib/rate-limit-refusal';
import { getClientIp } from '@/lib/request-ip';
import type {
  StripeWebhookDeps,
  StripeWebhookInput,
} from '@/src/adapters/controllers/stripe-webhook-controller';
import {
  HTTP_BAD_REQUEST,
  HTTP_INTERNAL_SERVER_ERROR,
  HTTP_OK,
} from '@/src/adapters/shared/http-status';
import { STRIPE_WEBHOOK_RATE_LIMIT } from '@/src/adapters/shared/rate-limits';
import { projectSafeErrorDiagnostics } from '@/src/adapters/shared/safe-error-diagnostics';
import { isApplicationError } from '@/src/application/errors';
import type { RateLimiter } from '@/src/application/ports/gateways';
import type { Logger } from '@/src/application/ports/logger';
import type { FailedWebhookKind } from '@/src/application/ports/operational-alerts';

export type StripeWebhookRouteContainer = {
  logger: Pick<Logger, 'error' | 'warn'>;
  createStripeWebhookDeps: () => StripeWebhookDeps;
  createRateLimiter: () => RateLimiter;
};

export function createWebhookHandler(
  createContainer: () => StripeWebhookRouteContainer,
  processStripeWebhook: (
    deps: StripeWebhookDeps,
    input: StripeWebhookInput,
  ) => Promise<void>,
  alert: (kind: FailedWebhookKind) => Promise<void>,
) {
  const reportFailure = () => alert('webhook_failed.stripe');

  // biome-ignore lint/correctness/noComponentHookFactories: the Next.js POST route handler, not a React component.
  return async function POST(req: Request) {
    const signature = req.headers.get('stripe-signature');
    if (!signature) {
      return NextResponse.json(
        { error: 'Missing stripe-signature header' },
        { status: HTTP_BAD_REQUEST },
      );
    }

    const container = createContainer();

    const refusal = await refuseRateLimitedRequest({
      createRateLimiter: () => container.createRateLimiter(),
      key: `webhook:stripe:${getClientIp(req.headers)}`,
      policy: STRIPE_WEBHOOK_RATE_LIMIT,
      logger: container.logger,
      logMessage: 'Stripe webhook rate limiter failed',
      reportFailure,
    });
    if (refusal) return refusal;

    const rawBody = await req.text();

    try {
      await processStripeWebhook(container.createStripeWebhookDeps(), {
        rawBody,
        signature,
      });

      return NextResponse.json({ received: true }, { status: HTTP_OK });
    } catch (error) {
      if (
        isApplicationError(error) &&
        (error.code === 'INVALID_WEBHOOK_SIGNATURE' ||
          error.code === 'INVALID_WEBHOOK_PAYLOAD')
      ) {
        // BUG-325: anyone can send a bad signature, so it is a warning; a bad
        // payload behind a valid signature means Stripe sent something
        // unexpected, so it stays an error.
        if (error.code === 'INVALID_WEBHOOK_SIGNATURE') {
          container.logger.warn(
            { error: projectSafeErrorDiagnostics(error) },
            'Stripe webhook signature verification failed',
          );
        } else {
          container.logger.error(
            { error: projectSafeErrorDiagnostics(error) },
            'Stripe webhook validation failed',
          );
          await reportFailure();
        }
        return NextResponse.json(
          { error: 'Webhook validation failed' },
          { status: HTTP_BAD_REQUEST },
        );
      }

      container.logger.error(
        { error: projectSafeErrorDiagnostics(error) },
        'Stripe webhook failed',
      );
      await reportFailure();
      return NextResponse.json(
        { error: 'Webhook processing failed' },
        { status: HTTP_INTERNAL_SERVER_ERROR },
      );
    }
  };
}
