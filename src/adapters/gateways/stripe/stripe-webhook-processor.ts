import { z } from 'zod';
import type { StripePriceIds } from '@/src/adapters/config/stripe-prices';
import {
  type RetrievedStripeSubscription,
  retrieveAndNormalizeStripeSubscription,
  retrieveStripeSubscription,
} from '@/src/adapters/gateways/stripe/stripe-subscription-normalizer';
import {
  extractSubscriptionRef,
  stripeEventWithSubscriptionRefSchema,
  stripeExpiredTrialPaymentMethodSetupSessionSchema,
  stripeSetupIntentSchema,
  stripeSubscriptionSchema,
  stripeTimestampSchema,
  stripeTrialPaymentMethodSetupSessionSchema,
  subscriptionEventTypes,
} from '@/src/adapters/gateways/stripe/stripe-webhook-schemas';
import { isMissingStripeCustomerError } from '@/src/adapters/gateways/stripe-customer-deleter';
import { projectSafeErrorDiagnostics } from '@/src/adapters/shared/safe-error-diagnostics';
import { STRIPE_SUBSCRIPTION_METADATA_E2E_OWNER_FIELD } from '@/src/adapters/shared/stripe-subscription-errors';
import type { StripeClient } from '@/src/adapters/shared/stripe-types';
import { ApplicationError } from '@/src/application/errors';
import type { WebhookEventResult } from '@/src/application/ports/gateways';
import type { Logger } from '@/src/application/ports/logger';
import type { Sha256Hasher } from '@/src/application/ports/sha256-hasher';
import { MS_PER_SECOND } from '@/src/domain/services';
import type { StripeCallBudget } from './stripe-call-budget';
import {
  type CheckoutDisclosureResolver,
  hasInitialSubscriptionConsentMarker,
  readCompletedSubscriptionCheckout,
} from './stripe-checkout-consent';
import { isValidStripeConsentStateSignature } from './stripe-consent-state';

import {
  constructStripeWebhookEvent,
  webhookSignatureFailureReason,
} from './stripe-webhook-signature';

export type { CheckoutDisclosureResolver } from './stripe-checkout-consent';

function hasSessionMode(
  payload: unknown,
  mode: 'setup' | 'subscription',
): boolean {
  return (
    typeof payload === 'object' &&
    payload !== null &&
    (payload as Record<string, unknown>).mode === mode
  );
}

function expandableId(value: string | { id: string }): string {
  return typeof value === 'string' ? value : value.id;
}

function eventOccurredAt(event: { created?: number }): Date | undefined {
  const parsed = stripeTimestampSchema.safeParse(event.created);
  return parsed.success && parsed.data > 0
    ? new Date(parsed.data * MS_PER_SECOND)
    : undefined;
}

function eventAcceptedAt(event: { created?: number }): Date {
  const occurredAt = eventOccurredAt(event);
  if (!occurredAt) {
    throw new ApplicationError(
      'INVALID_WEBHOOK_PAYLOAD',
      'Stripe consent event has no valid creation timestamp',
    );
  }
  return occurredAt;
}

// GitHub #883: a webhook with an E2E owner (only the dev preview has one)
// shares its Stripe test account with other environments, whose add-card
// Sessions carry consent state signed with their own secrets. A Session that
// fails verification is skipped, as another owner's subscription events are,
// when its Customer carries another e2e_owner, or is gone: E2E teardown
// deletes its Customers, often before Stripe delivers the event, and with the
// Customer gone nothing here is left to act on. A live Customer without that
// evidence keeps it an invalid payload, so a misconfigured secret here is
// still reported. Nothing is written either way; production has no E2E owner
// and never looks.
async function unverifiedSetupStateError(input: {
  stripe: StripeClient;
  customerId: string;
  webhookE2EOwner: string | undefined;
  message: string;
}): Promise<ApplicationError> {
  if (input.webhookE2EOwner) {
    // A Customer Stripe does not hold is gone; any other read failure
    // propagates so Stripe retries the delivery.
    const customer = await input.stripe.customers
      .retrieve(input.customerId)
      .catch((error: unknown) => {
        if (isMissingStripeCustomerError(error)) return null;
        throw error;
      });
    if (customer === null || customer.deleted === true) {
      return new ApplicationError(
        'STRIPE_ERROR',
        'Trial setup consent state is unverifiable and its Customer is gone',
        {
          [STRIPE_SUBSCRIPTION_METADATA_E2E_OWNER_FIELD]: ['mismatch'],
          consent_state_signature: ['customer_gone'],
        },
      );
    }
    const customerE2EOwner = customer.metadata?.e2e_owner;
    if (customerE2EOwner && customerE2EOwner !== input.webhookE2EOwner) {
      return new ApplicationError(
        'STRIPE_ERROR',
        'Trial setup consent state was signed in another environment',
        {
          [STRIPE_SUBSCRIPTION_METADATA_E2E_OWNER_FIELD]: ['mismatch'],
          consent_state_signature: ['foreign_environment'],
        },
      );
    }
  }
  return new ApplicationError('INVALID_WEBHOOK_PAYLOAD', input.message);
}

async function getTrialPaymentMethodSetupCompletion(input: {
  stripe: StripeClient;
  event: ReturnType<StripeClient['webhooks']['constructEvent']>;
  stateSecret: string;
  logger: Logger;
  webhookE2EOwner?: string | undefined;
}): Promise<
  NonNullable<WebhookEventResult['trialPaymentMethodSetupCompletion']>
> {
  const parsed = stripeTrialPaymentMethodSetupSessionSchema.safeParse(
    input.event.data.object,
  );
  if (!parsed.success) {
    input.logger.error(
      {
        eventId: input.event.id,
        type: input.event.type,
        error: z.flattenError(parsed.error),
      },
      'Invalid Stripe trial payment-method setup completion',
    );
    throw new ApplicationError(
      'INVALID_WEBHOOK_PAYLOAD',
      'Invalid Stripe trial payment-method setup completion',
    );
  }

  const { consent_state_signature: signature, ...signedMetadata } =
    parsed.data.metadata;
  if (
    !isValidStripeConsentStateSignature(
      signedMetadata,
      signature,
      input.stateSecret,
    )
  ) {
    throw await unverifiedSetupStateError({
      stripe: input.stripe,
      customerId: parsed.data.metadata.consent_customer_id,
      webhookE2EOwner: input.webhookE2EOwner,
      message: 'Invalid trial payment-method setup state signature',
    });
  }

  const { setupIntents } = input.stripe;
  const retrieved = await setupIntents.retrieve(
    expandableId(parsed.data.setup_intent),
    { expand: ['payment_method'] },
  );
  const setupIntent = stripeSetupIntentSchema.safeParse(retrieved);
  if (!setupIntent.success) {
    const paymentMethod = retrieved.payment_method;
    input.logger.error(
      {
        eventId: input.event.id,
        setupIntentStatus: retrieved.status,
        paymentMethodType:
          typeof paymentMethod === 'object' ? paymentMethod?.type : undefined,
      },
      'Stripe trial setup did not save a card',
    );
    throw new ApplicationError(
      'INVALID_WEBHOOK_PAYLOAD',
      'Stripe trial setup did not save a card',
    );
  }

  const metadata = parsed.data.metadata;
  return {
    sessionId: parsed.data.id,
    userId: metadata.consent_user_id,
    externalCustomerId: metadata.consent_customer_id,
    externalSubscriptionId: metadata.consent_subscription_id,
    plan: metadata.consent_plan,
    amountCents: Number(metadata.consent_amount_cents),
    currency: metadata.consent_currency,
    frequency: metadata.consent_frequency,
    trialEndsAt: new Date(metadata.consent_trial_ends_at),
    disclosureVersion: metadata.consent_disclosure_version,
    termsVersion: metadata.consent_terms_version,
    termsHash: metadata.consent_terms_hash,
    stripePaymentMethodId: setupIntent.data.payment_method.id,
    acceptedAt: eventAcceptedAt(input.event),
  };
}

async function getTrialPaymentMethodSetupExpiration(input: {
  stripe: StripeClient;
  event: ReturnType<StripeClient['webhooks']['constructEvent']>;
  stateSecret: string;
  logger: Logger;
  webhookE2EOwner?: string | undefined;
}): Promise<
  NonNullable<WebhookEventResult['trialPaymentMethodSetupExpiration']>
> {
  const parsed = stripeExpiredTrialPaymentMethodSetupSessionSchema.safeParse(
    input.event.data.object,
  );
  if (!parsed.success) {
    input.logger.error(
      {
        eventId: input.event.id,
        type: input.event.type,
        error: z.flattenError(parsed.error),
      },
      'Invalid expired Stripe trial payment-method setup Session',
    );
    throw new ApplicationError(
      'INVALID_WEBHOOK_PAYLOAD',
      'Invalid expired Stripe trial payment-method setup Session',
    );
  }

  const { consent_state_signature: signature, ...signedMetadata } =
    parsed.data.metadata;
  if (
    !isValidStripeConsentStateSignature(
      signedMetadata,
      signature,
      input.stateSecret,
    )
  ) {
    throw await unverifiedSetupStateError({
      stripe: input.stripe,
      customerId: parsed.data.metadata.consent_customer_id,
      webhookE2EOwner: input.webhookE2EOwner,
      message: 'Invalid expired trial payment-method setup state signature',
    });
  }

  const metadata = parsed.data.metadata;
  return {
    sessionId: parsed.data.id,
    userId: metadata.consent_user_id,
    externalCustomerId: metadata.consent_customer_id,
    externalSubscriptionId: metadata.consent_subscription_id,
    plan: metadata.consent_plan,
    amountCents: Number(metadata.consent_amount_cents),
    currency: metadata.consent_currency,
    frequency: metadata.consent_frequency,
    trialEndsAt: new Date(metadata.consent_trial_ends_at),
    disclosureVersion: metadata.consent_disclosure_version,
    termsVersion: metadata.consent_terms_version,
    termsHash: metadata.consent_terms_hash,
    expiredAt: eventAcceptedAt(input.event),
  };
}

async function retrieveSubscriptionForRefEvent(input: {
  stripe: StripeClient;
  event: ReturnType<StripeClient['webhooks']['constructEvent']>;
  priceIds: StripePriceIds;
  logger: Logger;
  budget?: StripeCallBudget | undefined;
  webhookE2EOwner?: string | undefined;
}): Promise<RetrievedStripeSubscription | undefined> {
  const parsedPayload = stripeEventWithSubscriptionRefSchema.safeParse(
    input.event.data.object,
  );
  if (!parsedPayload.success) {
    input.logger.error(
      {
        eventId: input.event.id,
        type: input.event.type,
        error: z.flattenError(parsedPayload.error),
      },
      `Invalid Stripe ${input.event.type} webhook payload`,
    );

    throw new ApplicationError(
      'INVALID_WEBHOOK_PAYLOAD',
      `Invalid Stripe ${input.event.type} webhook payload`,
    );
  }

  const payload = parsedPayload.data;
  const subscriptionRef = extractSubscriptionRef(payload);
  if (!subscriptionRef) return undefined;

  return retrieveStripeSubscription({
    stripe: input.stripe,
    subscriptionRef,
    event: input.event,
    priceIds: input.priceIds,
    logger: input.logger,
    budget: input.budget,
    webhookE2EOwner: input.webhookE2EOwner,
  });
}

export async function processStripeWebhookEvent({
  stripe,
  webhookSecret,
  nextWebhookSecret,
  consentStateSecret,
  rawBody,
  signature,
  priceIds,
  logger,
  budget,
  webhookE2EOwner,
  resolveCheckoutDisclosure,
  sha256Hasher,
}: {
  stripe: StripeClient;
  webhookSecret: string;
  nextWebhookSecret?: string | undefined;
  consentStateSecret?: string | undefined;
  rawBody: string;
  signature: string;
  priceIds: StripePriceIds;
  logger: Logger;
  budget?: StripeCallBudget | undefined;
  webhookE2EOwner?: string | undefined;
  resolveCheckoutDisclosure: CheckoutDisclosureResolver;
  sha256Hasher: Sha256Hasher;
}): Promise<WebhookEventResult> {
  let event: ReturnType<StripeClient['webhooks']['constructEvent']>;
  try {
    event = constructStripeWebhookEvent({
      webhooks: stripe.webhooks,
      rawBody,
      signature,
      secret: webhookSecret,
      nextSecret: nextWebhookSecret,
    });
  } catch (error) {
    // BUG-325: anyone can send a bad signature, so it is a warning. A fixed
    // reason tells a misconfigured secret or a stale delivery from a
    // forgery, without Stripe's raw text.
    logger.warn(
      {
        error: projectSafeErrorDiagnostics(error),
        reason: webhookSignatureFailureReason(error),
      },
      'Webhook signature verification failed',
    );

    // The SDK's text stays out of the error too: since stripe-node 23.2.0 it
    // can name the signing secret's length and last four characters.
    throw new ApplicationError(
      'INVALID_WEBHOOK_SIGNATURE',
      'Invalid webhook signature',
    );
  }

  const result: WebhookEventResult = {
    eventId: event.id,
    type: event.type,
  };
  if (
    event.type === 'checkout.session.completed' &&
    hasSessionMode(event.data.object, 'setup')
  ) {
    if (!consentStateSecret) {
      throw new ApplicationError(
        'INTERNAL_ERROR',
        'Trial consent-state verification is not configured',
      );
    }
    const trialPaymentMethodSetupCompletion =
      await getTrialPaymentMethodSetupCompletion({
        stripe,
        event,
        stateSecret: consentStateSecret,
        logger,
        webhookE2EOwner,
      });
    return { ...result, trialPaymentMethodSetupCompletion };
  }

  if (
    event.type === 'checkout.session.expired' &&
    hasSessionMode(event.data.object, 'setup')
  ) {
    if (!consentStateSecret) {
      throw new ApplicationError(
        'INTERNAL_ERROR',
        'Trial consent-state verification is not configured',
      );
    }
    return {
      ...result,
      trialPaymentMethodSetupExpiration:
        await getTrialPaymentMethodSetupExpiration({
          stripe,
          event,
          stateSecret: consentStateSecret,
          logger,
          webhookE2EOwner,
        }),
    };
  }

  if (
    event.type === 'checkout.session.completed' ||
    event.type === 'checkout.session.expired' ||
    event.type === 'invoice.payment_failed' ||
    event.type === 'invoice.payment_succeeded' ||
    event.type === 'invoice.payment_action_required'
  ) {
    const retrieved = await retrieveSubscriptionForRefEvent({
      stripe,
      event,
      priceIds,
      logger,
      budget,
      webhookE2EOwner,
    });

    if (!retrieved) {
      if (
        event.type === 'checkout.session.completed' &&
        (hasSessionMode(event.data.object, 'subscription') ||
          hasInitialSubscriptionConsentMarker(event.data.object))
      ) {
        throw new ApplicationError(
          'INVALID_WEBHOOK_PAYLOAD',
          'Stripe consent completion has no subscription',
        );
      }
      return result;
    }

    const occurredAt = eventOccurredAt(event);
    const processed = {
      ...result,
      ...(occurredAt ? { occurredAt } : {}),
      subscriptionUpdate: retrieved.observation,
    };
    if (event.type !== 'checkout.session.completed') return processed;
    return {
      ...processed,
      completedSubscriptionCheckout: readCompletedSubscriptionCheckout({
        event,
        acceptedAt: occurredAt,
        retrieved,
        logger,
        resolveCheckoutDisclosure,
        sha256Hasher,
      }),
    };
  }

  if (!subscriptionEventTypes.has(event.type)) {
    return result;
  }

  const parsedSubscription = stripeSubscriptionSchema.safeParse(
    event.data.object,
  );
  if (!parsedSubscription.success) {
    logger.error(
      {
        eventId: event.id,
        type: event.type,
        error: z.flattenError(parsedSubscription.error),
      },
      'Invalid Stripe subscription webhook payload',
    );

    throw new ApplicationError(
      'INVALID_WEBHOOK_PAYLOAD',
      'Invalid Stripe subscription webhook payload',
    );
  }

  const subscriptionUpdate = await retrieveAndNormalizeStripeSubscription({
    stripe,
    subscriptionRef: parsedSubscription.data.id,
    event,
    priceIds,
    logger,
    budget,
    webhookE2EOwner,
  });

  const occurredAt = eventOccurredAt(event);
  return {
    ...result,
    ...(occurredAt ? { occurredAt } : {}),
    subscriptionUpdate,
  };
}
