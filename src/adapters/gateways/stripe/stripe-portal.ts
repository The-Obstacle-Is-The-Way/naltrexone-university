import { randomUUID } from 'node:crypto';
import type {
  BillingPortalSessionCreateParams,
  StripeClient,
} from '@/src/adapters/shared/stripe-types';
import { ApplicationError } from '@/src/application/errors';
import type {
  PaymentGatewayRequestOptions,
  PortalSessionInput,
} from '@/src/application/ports/gateways';
import type { Logger } from '@/src/application/ports/logger';
import type { StripeCallBudget } from './stripe-call-budget';
import { resolvePortalConfigurationId } from './stripe-portal-configurations';
import { callStripeWithRetry } from './stripe-retry';

export async function createStripePortalSession({
  stripe,
  input,
  options,
  logger,
  budget,
}: {
  stripe: StripeClient;
  input: PortalSessionInput;
  options?: PaymentGatewayRequestOptions | undefined;
  logger: Logger;
  budget?: StripeCallBudget | undefined;
}): Promise<{ url: string }> {
  // DEBT-414 F05: every session names the app's configuration for its
  // profile, never the Dashboard's default.
  const configuration = await resolvePortalConfigurationId({
    stripe,
    profile: input.profile,
    logger,
    budget,
  });
  const { cancelSubscriptionId } = input;
  const params = {
    customer: input.externalCustomerId,
    return_url: input.returnUrl,
    configuration,
    ...(cancelSubscriptionId !== undefined
      ? {
          flow_data: {
            type: 'subscription_cancel',
            subscription_cancel: { subscription: cancelSubscriptionId },
          },
        }
      : {}),
  } satisfies BillingPortalSessionCreateParams;

  // One key per review, stable across network retries of this request.
  const idempotencyKey =
    cancelSubscriptionId !== undefined
      ? `portal_cancel:${randomUUID()}`
      : options?.idempotencyKey;
  const requestOptions = idempotencyKey ? { idempotencyKey } : undefined;

  const session = await callStripeWithRetry({
    operation: 'billingPortal.sessions.create',
    fn: () =>
      requestOptions
        ? stripe.billingPortal.sessions.create(params, requestOptions)
        : stripe.billingPortal.sessions.create(params),
    logger,
    budget,
  });

  if (!session.url) {
    throw new ApplicationError(
      'STRIPE_ERROR',
      'Stripe Billing Portal Session URL is missing',
    );
  }

  return { url: session.url };
}
