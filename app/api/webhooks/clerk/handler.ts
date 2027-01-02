import { NextResponse } from 'next/server';
import { refuseRateLimitedRequest } from '@/lib/rate-limit-refusal';
import { getClientIp } from '@/lib/request-ip';
import type {
  ClerkWebhookDeps,
  ClerkWebhookEvent,
  ClerkWebhookTransaction,
} from '@/src/adapters/controllers/clerk-webhook-controller';
import type { StripeCallBudget } from '@/src/adapters/gateways/stripe/stripe-call-budget';
import {
  HTTP_BAD_REQUEST,
  HTTP_INTERNAL_SERVER_ERROR,
  HTTP_OK,
} from '@/src/adapters/shared/http-status';
import { CLERK_WEBHOOK_RATE_LIMIT } from '@/src/adapters/shared/rate-limits';
import { projectSafeErrorDiagnostics } from '@/src/adapters/shared/safe-error-diagnostics';
import { isApplicationError } from '@/src/application/errors';
import type { RateLimiter } from '@/src/application/ports/gateways';
import type { Logger } from '@/src/application/ports/logger';
import type { FailedWebhookKind } from '@/src/application/ports/operational-alerts';

type StripeClient = {
  customers: {
    del: (stripeCustomerId: string) => Promise<unknown>;
  };
};

export type ClerkWebhookRouteContainer = {
  logger: Logger;
  stripe: StripeClient;
  stripeBudget?: StripeCallBudget | undefined;
  createRateLimiter: () => RateLimiter;
  getClerkUserById: ClerkWebhookDeps['getClerkUserById'];
  transaction: <T>(
    fn: (tx: ClerkWebhookTransaction) => Promise<T>,
  ) => Promise<T>;
};

type VerifyWebhookFn = (req: Request) => Promise<ClerkWebhookEvent>;
type DeleteStripeCustomerFn = (
  stripe: StripeClient,
  logger: Logger,
  stripeCustomerId: string,
  budget?: StripeCallBudget,
) => Promise<void>;

export function createWebhookHandler(
  createContainer: () => ClerkWebhookRouteContainer,
  verifyWebhook: VerifyWebhookFn,
  processClerkWebhook: (
    deps: ClerkWebhookDeps,
    event: ClerkWebhookEvent,
  ) => Promise<void>,
  deleteStripeCustomer: DeleteStripeCustomerFn,
  alert: (kind: FailedWebhookKind) => Promise<void>,
) {
  const reportFailure = () => alert('webhook_failed.clerk');

  // biome-ignore lint/correctness/noComponentHookFactories: the Next.js POST route handler, not a React component.
  return async function POST(req: Request) {
    const container = createContainer();

    const refusal = await refuseRateLimitedRequest({
      createRateLimiter: () => container.createRateLimiter(),
      key: `webhook:clerk:${getClientIp(req.headers)}`,
      policy: CLERK_WEBHOOK_RATE_LIMIT,
      logger: container.logger,
      logMessage: 'Clerk webhook rate limiter failed',
      reportFailure,
    });
    if (refusal) return refusal;

    let event: ClerkWebhookEvent;
    try {
      event = await verifyWebhook(req);
    } catch (error) {
      // BUG-325: anyone can send a bad signature, so it is a warning; the
      // rate limiter bounds how many.
      container.logger.warn(
        {
          route: '/api/webhooks/clerk',
          error: projectSafeErrorDiagnostics(error),
        },
        'Clerk webhook signature verification failed',
      );
      return NextResponse.json(
        { error: 'Invalid webhook signature' },
        { status: HTTP_BAD_REQUEST },
      );
    }

    try {
      await processClerkWebhook(
        {
          transaction: container.transaction,
          deleteStripeCustomer: (stripeCustomerId) =>
            deleteStripeCustomer(
              container.stripe,
              container.logger,
              stripeCustomerId,
              container.stripeBudget,
            ),
          getClerkUserById: container.getClerkUserById,
          logger: container.logger,
        },
        event,
      );

      return NextResponse.json({ received: true }, { status: HTTP_OK });
    } catch (error) {
      if (
        isApplicationError(error) &&
        error.code === 'INVALID_WEBHOOK_PAYLOAD'
      ) {
        container.logger.error(
          { error: projectSafeErrorDiagnostics(error) },
          'Clerk webhook payload invalid',
        );
        await reportFailure();
        return NextResponse.json(
          { error: 'Webhook validation failed' },
          { status: HTTP_BAD_REQUEST },
        );
      }

      container.logger.error(
        { error: projectSafeErrorDiagnostics(error) },
        'Clerk webhook failed',
      );
      await reportFailure();
      return NextResponse.json(
        { error: 'Webhook processing failed' },
        { status: HTTP_INTERNAL_SERVER_ERROR },
      );
    }
  };
}
