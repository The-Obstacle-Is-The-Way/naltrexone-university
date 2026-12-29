import { z } from 'zod';
import {
  getSubscriptionPlanFromPriceId,
  type StripePriceIds,
} from '@/src/adapters/config/stripe-prices';
import {
  createStripeCheckoutSession,
  createStripeCustomer,
  createStripePortalSession,
  createStripeTrialPaymentMethodSetupSession,
  expireOtherOpenSubscriptionCheckoutSessions,
  processStripeWebhookEvent,
  retrieveAndNormalizeStripeSubscription,
} from '@/src/adapters/gateways/stripe';
import {
  STRIPE_SUBSCRIPTION_STATUSES,
  type StripeClient,
} from '@/src/adapters/shared/stripe-types';
import { ApplicationError, isApplicationError } from '@/src/application/errors';
import type {
  AttachTrialPaymentMethodInput,
  CheckoutSessionInput,
  CheckoutSessionOutput,
  CreateCustomerInput,
  CreateCustomerOutput,
  DetachTrialPaymentMethodInput,
  PaymentGateway,
  PaymentGatewayRequestOptions,
  PortalSessionInput,
  PortalSessionOutput,
  SetTrialSubscriptionDefaultPaymentMethodInput,
  SubscriptionObservation,
  TrialCardSubscription,
  TrialPaymentMethodSetupSessionInput,
  TrialPaymentMethodSetupSessionOutput,
  WebhookEventResult,
} from '@/src/application/ports/gateways';
import type { Logger } from '@/src/application/ports/logger';
import type { OperationalAlerts } from '@/src/application/ports/operational-alerts';
import type { Sha256Hasher } from '@/src/application/ports/sha256-hasher';
import { MS_PER_SECOND } from '@/src/domain/services';
import type { StripeCallBudget } from './stripe/stripe-call-budget';
import { stripeSubscriptionEndsByPeriodEnd } from './stripe/stripe-cancellation';
import { listStripeBlockingCustomerSubscriptions } from './stripe/stripe-customer-subscriptions';
import { callStripeWithRetry } from './stripe/stripe-retry';
import { restrictSubscriptionInvoicesToCards } from './stripe/stripe-subscription-invoice-methods';
import {
  FINAL_STRIPE_SUBSCRIPTION_STATUSES,
  stripeSubscriptionStatusToSubscriptionStatus,
} from './stripe/stripe-subscription-status';
import type { CheckoutDisclosureResolver } from './stripe/stripe-webhook-processor';
import {
  stripeSubscriptionItemSchema,
  stripeTimestampSchema,
} from './stripe/stripe-webhook-schemas';

// The Subscription fields a trial card's detach reads. Stripe sends the default
// as an id unless the request expands it.
const trialSetupSubscriptionSchema = z.object({
  status: z.string(),
  default_payment_method: z
    .union([z.string(), z.object({ id: z.string() })])
    .nullable()
    .optional(),
});

// DEBT-414 F19b: and the ones that say whether a card may still be saved.
const trialCardSubscriptionSchema = trialSetupSubscriptionSchema.extend({
  status: z.enum(STRIPE_SUBSCRIPTION_STATUSES),
  trial_end: stripeTimestampSchema.nullable().optional(),
  cancel_at_period_end: z.boolean(),
  cancel_at: stripeTimestampSchema.nullable().optional(),
  items: z.object({
    data: z.tuple([stripeSubscriptionItemSchema], z.unknown()),
  }),
});

function defaultPaymentMethodId(
  subscription: z.infer<typeof trialSetupSubscriptionSchema>,
): string | null {
  const paymentMethod = subscription.default_payment_method;
  return typeof paymentMethod === 'string'
    ? paymentMethod
    : (paymentMethod?.id ?? null);
}

export type StripePaymentGatewayDeps = {
  stripe: StripeClient;
  webhookSecret: string;
  // The next live endpoint's signing secret, set only while a major-release
  // migration overlaps two endpoints.
  nextWebhookSecret?: string | undefined;
  consentStateSecret?: string | undefined;
  priceIds: StripePriceIds;
  logger: Logger;
  budget?: StripeCallBudget | undefined;
  // BUG-343 option 5: a second live subscription is a person's to correct.
  operationalAlerts: Pick<OperationalAlerts, 'raise'>;
  webhookE2EOwner?: string | undefined;
  // DEBT-414 F15: verifies a consent text carried as its SHA-256.
  resolveCheckoutDisclosure: CheckoutDisclosureResolver;
  sha256Hasher: Sha256Hasher;
};

export class StripePaymentGateway implements PaymentGateway {
  constructor(private readonly deps: StripePaymentGatewayDeps) {}

  async createCustomer(
    input: CreateCustomerInput,
    options?: PaymentGatewayRequestOptions,
  ): Promise<CreateCustomerOutput> {
    return createStripeCustomer({
      stripe: this.deps.stripe,
      input,
      options,
      logger: this.deps.logger,
      budget: this.deps.budget,
    });
  }

  async createCheckoutSession(
    input: CheckoutSessionInput,
    _options?: PaymentGatewayRequestOptions,
  ): Promise<CheckoutSessionOutput> {
    // Checkout sessions use deterministic Stripe idempotency keys by user and
    // plan so concurrent same-plan starts collapse to one active session.
    return createStripeCheckoutSession({
      stripe: this.deps.stripe,
      input,
      priceIds: this.deps.priceIds,
      logger: this.deps.logger,
      budget: this.deps.budget,
      operationalAlerts: this.deps.operationalAlerts,
    });
  }

  async createTrialPaymentMethodSetupSession(
    input: TrialPaymentMethodSetupSessionInput,
  ): Promise<TrialPaymentMethodSetupSessionOutput> {
    const stateSecret = this.requireConsentStateSecret();
    return createStripeTrialPaymentMethodSetupSession({
      stripe: this.deps.stripe,
      input,
      logger: this.deps.logger,
      budget: this.deps.budget,
      stateSecret,
    });
  }

  async readTrialCardSubscription(input: {
    externalSubscriptionId: string;
  }): Promise<TrialCardSubscription> {
    const { subscriptions } = this.deps.stripe;
    const subscription = trialCardSubscriptionSchema.safeParse(
      await callStripeWithRetry({
        operation: 'subscriptions.retrieve_trial_card',
        fn: () => subscriptions.retrieve(input.externalSubscriptionId),
        logger: this.deps.logger,
        budget: this.deps.budget,
      }),
    );
    if (!subscription.success) {
      throw new ApplicationError(
        'STRIPE_ERROR',
        'Stripe returned an unreadable trial Subscription',
      );
    }
    const { data } = subscription;
    return {
      status: stripeSubscriptionStatusToSubscriptionStatus(data.status),
      plan:
        data.items.data.length === 1
          ? getSubscriptionPlanFromPriceId(
              data.items.data[0].price.id,
              this.deps.priceIds,
            )
          : null,
      trialEndsAt: data.trial_end
        ? new Date(data.trial_end * MS_PER_SECOND)
        : null,
      cancelAtPeriodEnd: stripeSubscriptionEndsByPeriodEnd({
        cancel_at_period_end: data.cancel_at_period_end,
        cancel_at: data.cancel_at,
        current_period_end: data.items.data[0].current_period_end,
      }),
      externalDefaultPaymentMethodId: defaultPaymentMethodId(data),
    };
  }

  async attachTrialPaymentMethod(
    input: AttachTrialPaymentMethodInput,
  ): Promise<void> {
    const { paymentMethods } = this.deps.stripe;
    const current = await callStripeWithRetry({
      operation: 'payment_methods.retrieve_trial_setup',
      fn: () => paymentMethods.retrieve(input.externalPaymentMethodId),
      logger: this.deps.logger,
      budget: this.deps.budget,
    });
    const currentCustomerId =
      typeof current.customer === 'string'
        ? current.customer
        : current.customer?.id;
    if (currentCustomerId === input.externalCustomerId) return;
    if (currentCustomerId) {
      throw new ApplicationError(
        'STRIPE_ERROR',
        'Trial PaymentMethod is attached to a different customer',
      );
    }

    const attached = await callStripeWithRetry({
      operation: 'payment_methods.attach_trial_setup',
      fn: () =>
        paymentMethods.attach(
          input.externalPaymentMethodId,
          { customer: input.externalCustomerId },
          {
            idempotencyKey: `trial_setup:${input.sessionId}:attach_payment_method`,
          },
        ),
      logger: this.deps.logger,
      budget: this.deps.budget,
    });
    const attachedCustomerId =
      typeof attached.customer === 'string'
        ? attached.customer
        : attached.customer?.id;
    if (attachedCustomerId !== input.externalCustomerId) {
      throw new ApplicationError(
        'STRIPE_ERROR',
        'Stripe did not confirm the verified PaymentMethod customer',
      );
    }
  }

  async detachTrialPaymentMethod(
    input: DetachTrialPaymentMethodInput,
  ): Promise<void> {
    const { paymentMethods, subscriptions } = this.deps.stripe;
    // BUG-364: Stripe keeps a detached card as the Subscription's default, so
    // that default is cleared first. Stripe refuses to change a final
    // Subscription, and a default another card holds is not this Session's.
    const subscription = trialSetupSubscriptionSchema.safeParse(
      await callStripeWithRetry({
        operation: 'subscriptions.retrieve_trial_setup_for_detach',
        fn: () => subscriptions.retrieve(input.externalSubscriptionId),
        logger: this.deps.logger,
        budget: this.deps.budget,
      }),
    );
    if (!subscription.success) {
      throw new ApplicationError(
        'STRIPE_ERROR',
        'Stripe returned an unreadable trial Subscription',
      );
    }
    if (
      defaultPaymentMethodId(subscription.data) ===
        input.externalPaymentMethodId &&
      !FINAL_STRIPE_SUBSCRIPTION_STATUSES.has(subscription.data.status)
    ) {
      await callStripeWithRetry({
        operation: 'subscriptions.clear_trial_setup_default_payment_method',
        fn: () =>
          subscriptions.update(
            input.externalSubscriptionId,
            { default_payment_method: '' },
            {
              idempotencyKey: `trial_setup:${input.sessionId}:clear_subscription_default`,
            },
          ),
        logger: this.deps.logger,
        budget: this.deps.budget,
      });
    }

    const current = await callStripeWithRetry({
      operation: 'payment_methods.retrieve_trial_setup_for_detach',
      fn: () => paymentMethods.retrieve(input.externalPaymentMethodId),
      logger: this.deps.logger,
      budget: this.deps.budget,
    });
    const currentCustomerId =
      typeof current.customer === 'string'
        ? current.customer
        : current.customer?.id;
    if (currentCustomerId !== input.externalCustomerId) return;

    await callStripeWithRetry({
      operation: 'payment_methods.detach_trial_setup',
      fn: () =>
        paymentMethods.detach(input.externalPaymentMethodId, undefined, {
          idempotencyKey: `trial_setup:${input.sessionId}:detach_payment_method`,
        }),
      logger: this.deps.logger,
      budget: this.deps.budget,
    });
  }

  async setTrialSubscriptionDefaultPaymentMethod(
    input: SetTrialSubscriptionDefaultPaymentMethodInput,
  ): Promise<void> {
    const { subscriptions } = this.deps.stripe;
    await callStripeWithRetry({
      operation: 'subscriptions.set_trial_setup_default_payment_method',
      fn: () =>
        subscriptions.update(
          input.externalSubscriptionId,
          { default_payment_method: input.externalPaymentMethodId },
          {
            idempotencyKey: `trial_setup:${input.sessionId}:set_subscription_default`,
          },
        ),
      logger: this.deps.logger,
      budget: this.deps.budget,
    });
  }

  async readSubscription(input: {
    externalSubscriptionId: string;
  }): Promise<SubscriptionObservation> {
    try {
      return await retrieveAndNormalizeStripeSubscription({
        stripe: this.deps.stripe,
        subscriptionRef: input.externalSubscriptionId,
        event: { id: 'billing_portal_review', type: 'subscriptions.retrieve' },
        priceIds: this.deps.priceIds,
        logger: this.deps.logger,
        budget: this.deps.budget,
        webhookE2EOwner: this.deps.webhookE2EOwner,
      });
    } catch (error) {
      // The shared normalizer names malformed data for its webhook callers.
      if (
        !isApplicationError(error) ||
        error.code !== 'INVALID_WEBHOOK_PAYLOAD'
      ) {
        throw error;
      }
      throw new ApplicationError(
        'STRIPE_ERROR',
        'Stripe returned an unreadable subscription',
        undefined,
        { cause: error },
      );
    }
  }

  async createPortalSession(
    input: PortalSessionInput,
    options?: PaymentGatewayRequestOptions,
  ): Promise<PortalSessionOutput> {
    return createStripePortalSession({
      stripe: this.deps.stripe,
      input,
      options,
      logger: this.deps.logger,
      budget: this.deps.budget,
    });
  }

  async listBlockingCustomerSubscriptions(input: {
    externalCustomerId: string;
  }): Promise<SubscriptionObservation[]> {
    return listStripeBlockingCustomerSubscriptions({
      stripe: this.deps.stripe,
      externalCustomerId: input.externalCustomerId,
      priceIds: this.deps.priceIds,
      logger: this.deps.logger,
      budget: this.deps.budget,
      webhookE2EOwner: this.deps.webhookE2EOwner,
    });
  }

  async expireOtherOpenCheckoutSessions(input: {
    externalCustomerId: string;
    keepSessionId: string;
    createdBefore?: Date;
  }): Promise<void> {
    await expireOtherOpenSubscriptionCheckoutSessions({
      stripe: this.deps.stripe,
      input,
      logger: this.deps.logger,
      budget: this.deps.budget,
      operationalAlerts: this.deps.operationalAlerts,
    });
  }

  async restrictSubscriptionInvoicesToCards(input: {
    externalSubscriptionId: string;
  }): Promise<void> {
    await restrictSubscriptionInvoicesToCards({
      stripe: this.deps.stripe,
      externalSubscriptionId: input.externalSubscriptionId,
      logger: this.deps.logger,
      budget: this.deps.budget,
    });
  }

  async processWebhookEvent(
    rawBody: string,
    signature: string,
  ): Promise<WebhookEventResult> {
    return processStripeWebhookEvent({
      stripe: this.deps.stripe,
      webhookSecret: this.deps.webhookSecret,
      nextWebhookSecret: this.deps.nextWebhookSecret,
      consentStateSecret: this.deps.consentStateSecret,
      rawBody,
      signature,
      priceIds: this.deps.priceIds,
      logger: this.deps.logger,
      budget: this.deps.budget,
      webhookE2EOwner: this.deps.webhookE2EOwner,
      resolveCheckoutDisclosure: this.deps.resolveCheckoutDisclosure,
      sha256Hasher: this.deps.sha256Hasher,
    });
  }

  private requireConsentStateSecret(): string {
    const secret = this.deps.consentStateSecret;
    if (!secret) {
      throw new ApplicationError(
        'INTERNAL_ERROR',
        'Trial consent-state signing is not configured',
      );
    }
    return secret;
  }
}
