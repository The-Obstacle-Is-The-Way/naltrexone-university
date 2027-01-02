import { redirect } from 'next/navigation';
import { ROUTES } from '@/lib/routes';
import { getSubscriptionPlanFromPriceId } from '@/src/adapters/config/stripe-prices';
import { isOwnFailure } from '@/src/adapters/controllers/action-result';
import {
  stripeSubscriptionEndsByPeriodEnd,
  stripeSubscriptionStatusToSubscriptionStatus,
} from '@/src/adapters/gateways/stripe';
import { callStripeWithRetry } from '@/src/adapters/gateways/stripe/stripe-retry';
import { CHECKOUT_SUCCESS_RATE_LIMIT } from '@/src/adapters/shared/rate-limits';
import { projectSafeErrorDiagnostics } from '@/src/adapters/shared/safe-error-diagnostics';
import { isSubscriptionObservationAttemptsExhaustedError } from '@/src/application/errors';
import { persistSubscriptionObservation } from '@/src/application/shared/persist-subscription-observation';
import {
  determineNonEntitledReason,
  MS_PER_SECOND,
} from '@/src/domain/services';
import {
  isEntitledStatus,
  type SubscriptionStatus,
} from '@/src/domain/value-objects';
import {
  type CheckoutSuccessAssertions,
  createCheckoutSuccessAssertions,
} from './checkout-success-assertions';
import { getCheckoutSuccessDeps } from './checkout-success-deps';
import type {
  CheckoutSuccessDeps,
  CheckoutSuccessSyncResult,
  CheckoutSuccessTransaction,
  SyncCheckoutSuccessInput,
} from './checkout-success-types';

export type {
  CheckoutSuccessDeps,
  CheckoutSuccessSyncResult,
  CheckoutSuccessTransaction,
};
export { getCheckoutSuccessDeps };

const CHECKOUT_ERROR_ROUTE = `${ROUTES.PRICING}?checkout=error`;

type EffectiveSubscription = {
  status: SubscriptionStatus;
  currentPeriodEnd: Date;
};

function getStripeId(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value !== 'object' || value === null) return null;

  const record = value as { id?: unknown };
  return typeof record.id === 'string' ? record.id : null;
}

/**
 * Eagerly sync the user's subscription after checkout completion.
 *
 * Stripe webhooks are eventually consistent; users often reach the success page
 * before the webhook updates our database. This function fetches the checkout
 * session/subscription from Stripe and upserts the minimal subscription state
 * first, so entitlement is correct before the user can reach the app.
 *
 * Entitled outcomes resolve with the synced status so the page renders the
 * confirmation interstitial (DEBT-412). Invalid, signed-out, and non-entitled
 * outcomes still redirect away before the page body renders.
 *
 * Webhooks remain necessary for lifecycle events when the user is not present
 * (renewals, payment failures, admin actions).
 *
 * See ADR-014: Stripe eager sync pattern.
 */
// BUG-325: anyone can put any text in session_id. A Stripe Checkout session
// ID is cs_ and then letters, digits and underscores, so other text is
// refused before Clerk or Stripe is called, and it is never logged.
const CHECKOUT_SESSION_ID = /^cs_[A-Za-z0-9_]{1,255}$/;

function isStripeResourceMissing(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'resource_missing'
  );
}

// Raised inside the Stripe read so nothing is written to the signed-in
// account; the sync turns it into its result.
class PurchaseOnAnotherAccount extends Error {}

export async function syncCheckoutSuccess(
  input: SyncCheckoutSuccessInput,
  deps?: CheckoutSuccessDeps,
  redirectFn: (url: string) => never = redirect,
): Promise<CheckoutSuccessSyncResult> {
  const d = await getCheckoutSuccessDeps(deps);
  let mayHavePaid = false;

  // DEBT-559: the buyer now reads that the checkout failed, and may buy again.
  let isReported = false;
  const reportUnconfirmedPurchase = () => {
    if (!mayHavePaid || isReported) return;
    isReported = true;
    d.alertAfterReply?.('completed_checkout_unconfirmed');
  };

  const fail = (
    reason: string,
    context: Record<string, unknown> = {},
  ): never => {
    d.logger.info(
      {
        reason,
        route: ROUTES.CHECKOUT_SUCCESS,
        ...context,
      },
      'Checkout success redirected to checkout error',
    );
    d.logger.error(
      {
        reason,
        ...context,
      },
      'Checkout success validation failed',
    );
    reportUnconfirmedPurchase();
    return redirectFn(CHECKOUT_ERROR_ROUTE);
  };

  // A visit with an ID that is not a real session is a failed visit, not an
  // error to report.
  const failQuietly = (
    reason: string,
    context: Record<string, unknown>,
  ): never => {
    d.logger.info(
      { reason, route: ROUTES.CHECKOUT_SUCCESS, ...context },
      'Checkout success redirected to checkout error',
    );
    return redirectFn(CHECKOUT_ERROR_ROUTE);
  };

  const failOnError = (error: unknown): never => {
    if (isOwnFailure(error)) reportUnconfirmedPurchase();
    throw error;
  };

  const assertions: CheckoutSuccessAssertions =
    createCheckoutSuccessAssertions(fail);

  const sessionId = input.sessionId;
  // Users can land here via direct navigation or a tampered URL; treat missing
  // session_id as an invalid checkout completion.
  assertions.assertNonEmptyString(sessionId, 'missing_session_id', {
    sessionId,
  });
  if (!CHECKOUT_SESSION_ID.test(sessionId)) {
    return failQuietly('invalid_session_id', {
      sessionIdLength: sessionId.length,
    });
  }

  const clerkAuth = await d.getClerkAuth();
  if (!clerkAuth.userId) {
    const returnBackUrl = new URL(ROUTES.CHECKOUT_SUCCESS, d.appUrl);
    returnBackUrl.searchParams.set('session_id', sessionId);
    return clerkAuth.redirectToSignIn({ returnBackUrl });
  }

  // BUG-325: a well-shaped session ID still costs a Clerk lookup and a Stripe
  // call, so each signed-in user is limited first. A buyer's confirmation
  // matters more than the limit, so a limiter that fails lets the visit in.
  const limit = await d.rateLimiter
    .limit({
      key: `checkout-success:${clerkAuth.userId}`,
      ...CHECKOUT_SUCCESS_RATE_LIMIT,
    })
    .catch((error: unknown) => {
      d.logger.warn?.(
        { error: projectSafeErrorDiagnostics(error) },
        'Checkout success rate limiter failed; continuing without it',
      );
      return null;
    });
  if (limit && !limit.success) {
    return failQuietly('rate_limited', {});
  }

  // Until Stripe answers, nobody knows whether this visitor paid.
  mayHavePaid = true;
  const user = await d.authGateway.requireUser().catch(failOnError);

  const retryLogger = {
    warn: (context: Record<string, unknown>, message: string) => {
      if (d.logger.warn) d.logger.warn(context, message);
      else d.logger.error(context, message);
    },
  };
  const session = await callStripeWithRetry({
    operation: 'checkout.sessions.retrieve_success',
    budget: d.stripeBudget,
    logger: retryLogger,
    fn: () =>
      d.stripe.checkout.sessions.retrieve(sessionId, {
        expand: ['subscription'],
      }),
  }).catch((error: unknown) => {
    if (isStripeResourceMissing(error)) {
      // The same answer covers a session that exists under the other mode's
      // key: a setup error that fails every buyer, so it stays an error.
      if (
        error instanceof Error &&
        /similar object exists in (live|test) mode/.test(error.message)
      ) {
        d.logger.error(
          { route: ROUTES.CHECKOUT_SUCCESS },
          'Checkout success session exists only in the other Stripe mode',
        );
        return redirectFn(CHECKOUT_ERROR_ROUTE);
      }
      return failQuietly('invalid_session_id', {
        sessionIdLength: sessionId.length,
      });
    }
    return failOnError(error);
  });
  mayHavePaid =
    session.mode === 'subscription' && session.status === 'complete';

  const stripeCustomerId = getStripeId(session.customer);
  const subscriptionId = getStripeId(session.subscription);
  // A completed subscription checkout must have both a customer and a subscription.
  assertions.assertNonEmptyString(stripeCustomerId, 'missing_stripe_ids', {
    sessionId,
    stripeCustomerId,
    subscriptionId,
  });
  assertions.assertNonEmptyString(subscriptionId, 'missing_stripe_ids', {
    sessionId,
    stripeCustomerId,
    subscriptionId,
  });

  const retrieveObservation = async () => {
    const subscription = await callStripeWithRetry({
      operation: 'subscriptions.retrieve_success',
      budget: d.stripeBudget,
      logger: retryLogger,
      fn: () => d.stripe.subscriptions.retrieve(subscriptionId),
    });

    const metadataUserId = subscription.metadata?.user_id;
    assertions.assertNonEmptyString(metadataUserId, 'missing_user_id', {
      sessionId,
      metadataUserId: metadataUserId ?? null,
    });
    // Prevent cross-account leakage if the user switches accounts mid-checkout.
    // DEBT-501 item 5: the page says whose purchase it is; "Checkout failed"
    // would invite a second purchase.
    if (metadataUserId !== user.id) {
      d.logger.warn?.(
        {
          reason: 'user_id_mismatch',
          sessionId,
          metadataUserId,
          userId: user.id,
        },
        'Checkout success: the purchase belongs to another account',
      );
      throw new PurchaseOnAnotherAccount();
    }

    const stripeStatus = subscription.status;
    // Reject malformed subscription objects and unexpected statuses.
    assertions.assertNonEmptyString(
      stripeStatus,
      'invalid_subscription_status',
      {
        sessionId,
        status: stripeStatus ?? null,
      },
    );
    assertions.assertStripeSubscriptionStatus(
      stripeStatus,
      'invalid_subscription_status',
      {
        sessionId,
        status: stripeStatus,
      },
    );
    const status: SubscriptionStatus =
      stripeSubscriptionStatusToSubscriptionStatus(stripeStatus);

    const subscriptionItem = subscription.items?.data?.[0];
    const currentPeriodEndSeconds = subscriptionItem?.current_period_end;
    // Entitlement depends on a current billing period end timestamp.
    assertions.assertStripeTimestamp(
      currentPeriodEndSeconds,
      'missing_current_period_end',
      {
        sessionId,
        currentPeriodEndSeconds: currentPeriodEndSeconds ?? null,
      },
    );

    const cancelAtPeriodEnd = subscription.cancel_at_period_end;
    // We persist cancel-at-period-end to display accurately in billing UI.
    assertions.assertBoolean(
      cancelAtPeriodEnd,
      'missing_cancel_at_period_end',
      {
        sessionId,
        cancelAtPeriodEnd: cancelAtPeriodEnd ?? null,
      },
    );

    // DEBT-414 F02: the service start and billing anchor locate the yearly
    // reminder for a monthly plan.
    const startDateSeconds = subscription.start_date;
    assertions.assertStripeTimestamp(startDateSeconds, 'missing_start_date', {
      sessionId,
      startDateSeconds: startDateSeconds ?? null,
    });
    const billingCycleAnchorSeconds = subscription.billing_cycle_anchor;
    assertions.assertStripeTimestamp(
      billingCycleAnchorSeconds,
      'missing_billing_cycle_anchor',
      {
        sessionId,
        billingCycleAnchorSeconds: billingCycleAnchorSeconds ?? null,
      },
    );

    const priceId = subscriptionItem?.price?.id;
    // We map the Stripe price id back to a domain plan (monthly/annual).
    assertions.assertNonEmptyString(priceId, 'missing_price_id', {
      sessionId,
      priceId: priceId ?? null,
    });

    const plan = getSubscriptionPlanFromPriceId(priceId, d.priceIds);
    // Mismatched price IDs usually means environment misconfiguration.
    assertions.assertNotNull(plan, 'unknown_plan', {
      sessionId,
      priceId,
      configuredPriceIds: d.priceIds,
    });

    return {
      // DEBT-414 F04: a cancellation scheduled through cancel_at counts too.
      cancelAtPeriodEnd: stripeSubscriptionEndsByPeriodEnd({
        cancel_at_period_end: cancelAtPeriodEnd,
        cancel_at: subscription.cancel_at,
        current_period_end: currentPeriodEndSeconds,
      }),
      currentPeriodEnd: new Date(currentPeriodEndSeconds * MS_PER_SECOND),
      startedAt: new Date(startDateSeconds * MS_PER_SECOND),
      billingCycleAnchor: new Date(billingCycleAnchorSeconds * MS_PER_SECOND),
      externalSubscriptionId: subscriptionId,
      plan,
      status,
      userId: metadataUserId,
    };
  };

  const storePurchase = async (): Promise<EffectiveSubscription> => {
    try {
      const { observation, write } = await persistSubscriptionObservation({
        userId: user.id,
        readVersion: (userId) =>
          d.subscriptionVersions.findObservationVersionByUserId(userId),
        retrieve: retrieveObservation,
        getUserId: (subscription) => subscription.userId,
        persist: (subscription, expectedVersion) =>
          d.transaction(async ({ stripeCustomers, subscriptions }) => {
            // Stripe webhook, checkout-success, and reconcile use advisory(user)
            // -> stripe_subscriptions -> stripe_customers. User deletion is the
            // fourth writer and takes the same advisory before its inverse cascade.
            const result = await subscriptions.upsert({
              userId: subscription.userId,
              externalSubscriptionId: subscription.externalSubscriptionId,
              plan: subscription.plan,
              status: subscription.status,
              currentPeriodEnd: subscription.currentPeriodEnd,
              cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
              startedAt: subscription.startedAt,
              billingCycleAnchor: subscription.billingCycleAnchor,
              expectedVersion,
            });

            if (result.persisted) {
              await stripeCustomers.insert(user.id, stripeCustomerId, {
                conflictStrategy: 'authoritative',
              });
            }

            return result;
          }),
      });

      return write.persisted ? observation : write.current;
    } catch (error) {
      if (!isSubscriptionObservationAttemptsExhaustedError(error)) {
        throw error;
      }

      const logContext = {
        attempts: error.attempts,
        reason: error.reason,
        userId: user.id,
      };
      const current = await d.transaction(({ subscriptions }) =>
        subscriptions.findByUserId(user.id),
      );
      if (current === null) {
        d.logger.error(
          logContext,
          'Checkout success CAS exhausted with no current subscription row',
        );
        throw error;
      }

      d.logger.info(
        logContext,
        'Checkout success recovered entitlement from current row after CAS exhaustion',
      );
      return current;
    }
  };

  let effectiveSubscription: EffectiveSubscription;
  try {
    effectiveSubscription = await storePurchase();
  } catch (error) {
    if (error instanceof PurchaseOnAnotherAccount) {
      return { purchaseOnAnotherAccount: true };
    }
    reportUnconfirmedPurchase();
    throw error;
  }

  const effectiveStatus = effectiveSubscription.status;
  const effectiveCurrentPeriodEnd = effectiveSubscription.currentPeriodEnd;
  const hasActiveSubscriptionPeriod =
    effectiveCurrentPeriodEnd.getTime() > Date.now();
  const isEntitled =
    isEntitledStatus(effectiveStatus) && hasActiveSubscriptionPeriod;

  if (!isEntitled) {
    const reason = determineNonEntitledReason(
      effectiveStatus,
      hasActiveSubscriptionPeriod,
    );

    redirectFn(`${ROUTES.PRICING}?reason=${reason}`);
    return { status: effectiveStatus };
  }

  return { status: effectiveStatus };
}
