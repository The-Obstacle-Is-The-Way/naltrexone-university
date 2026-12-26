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
  stripeSubscriptionCheckoutConsentSessionSchema,
  stripeSubscriptionSchema,
  stripeTrialPaymentMethodSetupSessionSchema,
  subscriptionEventTypes,
} from '@/src/adapters/gateways/stripe/stripe-webhook-schemas';
import { isMissingStripeCustomerError } from '@/src/adapters/gateways/stripe-customer-deleter';
import { projectSafeErrorDiagnostics } from '@/src/adapters/shared/safe-error-diagnostics';
import { STRIPE_SUBSCRIPTION_METADATA_E2E_OWNER_FIELD } from '@/src/adapters/shared/stripe-subscription-errors';
import type { StripeClient } from '@/src/adapters/shared/stripe-types';
import { ApplicationError } from '@/src/application/errors';
import type {
  RenewalTermsSnapshot,
  WebhookEventResult,
} from '@/src/application/ports/gateways';
import type { Logger } from '@/src/application/ports/logger';
import type { Sha256Hasher } from '@/src/application/ports/sha256-hasher';
import type { StripeCallBudget } from './stripe-call-budget';
import { isValidStripeConsentStateSignature } from './stripe-consent-state';
import {
  verifiedTrialEnd,
  wasSoldWithExactTrialEnd,
} from './stripe-dated-trial';
import {
  constructStripeWebhookEvent,
  webhookSignatureFailureReason,
} from './stripe-webhook-signature';

function isSetupSessionPayload(payload: unknown): boolean {
  return (
    typeof payload === 'object' &&
    payload !== null &&
    (payload as Record<string, unknown>).mode === 'setup'
  );
}

function expandableId(value: string | { id: string }): string {
  return typeof value === 'string' ? value : value.id;
}

function completedSubscriptionCheckoutOf(
  payload: unknown,
): { sessionId: string; externalCustomerId: string } | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const session = payload as Record<string, unknown>;
  if (session.mode !== 'subscription' || typeof session.id !== 'string') {
    return null;
  }
  // Stripe sends the customer as an id; webhook payloads are not expanded.
  return typeof session.customer === 'string'
    ? { sessionId: session.id, externalCustomerId: session.customer }
    : null;
}

function eventOccurredAt(event: { created?: number }): Date | undefined {
  const created = event.created;
  if (created === undefined || !Number.isInteger(created) || created <= 0) {
    return undefined;
  }
  return new Date(created * 1000);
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

function hasInitialSubscriptionConsentMarker(payload: unknown): boolean {
  if (typeof payload !== 'object' || payload === null) return false;
  const record = payload as Record<string, unknown>;
  const metadata = record.metadata;
  const consent = record.consent;
  return (
    (typeof metadata === 'object' &&
      metadata !== null &&
      Object.keys(metadata).some((key) => key.startsWith('renewal_'))) ||
    (typeof consent === 'object' &&
      consent !== null &&
      (consent as Record<string, unknown>).terms_of_service === 'accepted')
  );
}

function checkoutSessionId(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const id = (payload as Record<string, unknown>).id;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

function sessionMetadata(payload: unknown): Record<string, unknown> {
  if (typeof payload !== 'object' || payload === null) return {};
  const { metadata } = payload as Record<string, unknown>;
  return typeof metadata === 'object' && metadata !== null
    ? (metadata as Record<string, unknown>)
    : {};
}

// DEBT-414 F15: rebuilds a checkout consent text from the disclosure
// registry by version, plan and variant; null when none is registered. A
// trial sold with an exact end needs that end, which its text names (F19b).
export type CheckoutDisclosureResolver = (
  query: {
    disclosureVersion: string;
    plan: 'monthly' | 'annual';
  } & (
    | { variant: 'standard' | 'undated_trial' }
    | {
        variant: 'dated_trial';
        trialEndsAt: Date;
        terms: Pick<
          RenewalTermsSnapshot,
          'amountCents' | 'termsVersion' | 'termsHash' | 'cancellationMethod'
        >;
      }
  ),
) => string | null;

// The text carried verbatim, or the registered text a carried SHA-256
// verifies; null when a carried hash cannot be verified.
function acceptedDisclosureText(
  metadata: z.infer<
    typeof stripeSubscriptionCheckoutConsentSessionSchema
  >['metadata'],
  trialEndsAt: Date | null,
  deps: {
    resolveCheckoutDisclosure: CheckoutDisclosureResolver;
    sha256Hasher: Sha256Hasher;
  },
): string | null {
  if (metadata.renewal_disclosure_snapshot !== undefined) {
    return metadata.renewal_disclosure_snapshot;
  }
  const offer = {
    disclosureVersion: metadata.renewal_disclosure_version,
    plan: metadata.renewal_plan,
  };
  const registered = deps.resolveCheckoutDisclosure(
    trialEndsAt
      ? {
          ...offer,
          variant: 'dated_trial',
          trialEndsAt,
          terms: {
            amountCents: Number(metadata.renewal_amount_cents),
            termsVersion: metadata.renewal_terms_version,
            termsHash: metadata.renewal_terms_hash,
            cancellationMethod: metadata.renewal_cancellation_method,
          },
        }
      : {
          ...offer,
          variant:
            metadata.checkout_variant === 'standard'
              ? 'standard'
              : 'undated_trial',
        },
  );
  if (
    registered === null ||
    deps.sha256Hasher.hash(registered) !== metadata.renewal_disclosure_hash
  ) {
    return null;
  }
  return registered;
}

function getInitialSubscriptionConsent(input: {
  event: ReturnType<StripeClient['webhooks']['constructEvent']>;
  retrieved: RetrievedStripeSubscription;
  logger: Logger;
  resolveCheckoutDisclosure: CheckoutDisclosureResolver;
  sha256Hasher: Sha256Hasher;
}): NonNullable<WebhookEventResult['initialSubscriptionConsent']> | undefined {
  if (!hasInitialSubscriptionConsentMarker(input.event.data.object)) {
    return undefined;
  }

  const parsed = stripeSubscriptionCheckoutConsentSessionSchema.safeParse(
    input.event.data.object,
  );
  if (!parsed.success) {
    input.logger.warn(
      {
        eventId: input.event.id,
        type: input.event.type,
        sessionId: checkoutSessionId(input.event.data.object),
        reason: 'consent_evidence_invalid',
        validation: z.flattenError(parsed.error),
      },
      'Stripe subscription Checkout completed without usable consent evidence',
    );
    return undefined;
  }

  const metadata = parsed.data.metadata;
  const { observation: update, subscription } = input.retrieved;
  if (
    metadata.renewal_user_id !== update.userId ||
    parsed.data.client_reference_id !== update.userId ||
    expandableId(parsed.data.customer) !== update.externalCustomerId ||
    expandableId(parsed.data.subscription) !== update.externalSubscriptionId ||
    metadata.renewal_plan !== update.plan ||
    (metadata.renewal_plan === 'monthly' &&
      metadata.renewal_frequency !== 'month') ||
    (metadata.renewal_plan === 'annual' &&
      metadata.renewal_frequency !== 'year')
  ) {
    input.logger.warn(
      {
        eventId: input.event.id,
        type: input.event.type,
        sessionId: parsed.data.id,
        reason: 'consent_identity_mismatch',
      },
      'Stripe subscription Checkout consent does not match the subscription',
    );
    return undefined;
  }

  // DEBT-414 F19b: the accepted text named the end, so it is evidence only
  // of the trial Stripe ran to that end. A Subscription sold that way never
  // falls back to the older evidence without one.
  const trialEndsAt = verifiedTrialEnd(
    metadata.renewal_trial_end,
    subscription,
  );
  if (!trialEndsAt && wasSoldWithExactTrialEnd(metadata, subscription)) {
    input.logger.warn(
      {
        eventId: input.event.id,
        type: input.event.type,
        sessionId: parsed.data.id,
        reason: 'consent_trial_end_mismatch',
      },
      'Stripe subscription Checkout consent does not match the trial Stripe ran',
    );
    return undefined;
  }

  const disclosureSnapshot = acceptedDisclosureText(
    metadata,
    trialEndsAt,
    input,
  );
  if (disclosureSnapshot === null) {
    input.logger.warn(
      {
        eventId: input.event.id,
        type: input.event.type,
        sessionId: parsed.data.id,
        reason: 'consent_disclosure_unverified',
      },
      'Stripe subscription Checkout consent text is not a registered disclosure',
    );
    return undefined;
  }

  return {
    checkoutSessionId: parsed.data.id,
    userId: update.userId,
    externalCustomerId: update.externalCustomerId,
    externalSubscriptionId: update.externalSubscriptionId,
    plan: metadata.renewal_plan,
    amountCents: Number(metadata.renewal_amount_cents),
    currency: metadata.renewal_currency,
    frequency: metadata.renewal_frequency,
    disclosureSnapshot,
    disclosureVersion: metadata.renewal_disclosure_version,
    termsVersion: metadata.renewal_terms_version,
    termsHash: metadata.renewal_terms_hash,
    cancellationMethod: metadata.renewal_cancellation_method,
    acceptedAt: eventAcceptedAt(input.event),
    ...(trialEndsAt ? { trialEndsAt } : {}),
  };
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
  // BUG-343 option 3: the webhook ends the customer's other open
  // subscription Sessions once one completes.
  const completedSubscriptionCheckout =
    event.type === 'checkout.session.completed'
      ? completedSubscriptionCheckoutOf(event.data.object)
      : null;
  if (completedSubscriptionCheckout) {
    result.completedSubscriptionCheckout = completedSubscriptionCheckout;
  }

  if (
    event.type === 'checkout.session.completed' &&
    isSetupSessionPayload(event.data.object)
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
    isSetupSessionPayload(event.data.object)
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
        hasInitialSubscriptionConsentMarker(event.data.object)
      ) {
        throw new ApplicationError(
          'INVALID_WEBHOOK_PAYLOAD',
          'Stripe consent completion has no subscription',
        );
      }
      return result;
    }

    const initialSubscriptionConsent =
      event.type === 'checkout.session.completed'
        ? getInitialSubscriptionConsent({
            event,
            retrieved,
            logger,
            resolveCheckoutDisclosure,
            sha256Hasher,
          })
        : undefined;
    if (
      event.type === 'checkout.session.completed' &&
      !hasInitialSubscriptionConsentMarker(event.data.object)
    ) {
      logger.warn(
        {
          eventId: event.id,
          type: event.type,
          sessionId: checkoutSessionId(event.data.object),
          reason: 'consent_marker_missing',
        },
        'Stripe subscription Checkout completed without consent evidence',
      );
    }
    const occurredAt = eventOccurredAt(event);
    const processed = {
      ...result,
      ...(occurredAt ? { occurredAt } : {}),
      subscriptionUpdate: retrieved.observation,
    };
    if (initialSubscriptionConsent) {
      return { ...processed, initialSubscriptionConsent };
    }
    return event.type === 'checkout.session.completed' &&
      wasSoldWithExactTrialEnd(
        sessionMetadata(event.data.object),
        retrieved.subscription,
      )
      ? { ...processed, unusableTrialConsent: true }
      : processed;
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
