import type { StripeClient } from '@/src/adapters/shared/stripe-types';
import type {
  CheckoutConsentResult,
  Logger,
  RenewalTermsSnapshot,
  Sha256Hasher,
  WebhookEventResult,
} from '@/src/application/ports';
import {
  type CheckoutConsentFacts,
  decideCheckoutConsent,
} from '@/src/application/shared/checkout-consent';
import { MS_PER_SECOND } from '@/src/domain/services';
import {
  verifiedTrialEnd,
  wasSoldWithExactTrialEnd,
} from './stripe-dated-trial';
import type { RetrievedStripeSubscription } from './stripe-subscription-normalizer';
import {
  stripeSubscriptionCheckoutConsentSessionSchema,
  stripeTimestampSchema,
} from './stripe-webhook-schemas';

type Completion = NonNullable<
  WebhookEventResult['completedSubscriptionCheckout']
>;

// DEBT-414 F15, F19b: a disclosure is evidence only with the terms sold
// alongside it. Only the dated templates take an end to render.
export type CheckoutDisclosureResolver = (
  query: {
    disclosureVersion: string;
    plan: 'monthly' | 'annual';
    terms: Pick<
      RenewalTermsSnapshot,
      'amountCents' | 'termsVersion' | 'termsHash' | 'cancellationMethod'
    >;
  } & (
    | { variant: 'standard' | 'undated_trial'; inline?: boolean }
    | { variant: 'dated_trial'; trialEndsAt: Date }
  ),
) => string | null;

type Reading = {
  event: ReturnType<StripeClient['webhooks']['constructEvent']>;
  acceptedAt: Date | undefined;
  retrieved: RetrievedStripeSubscription;
  logger: Logger;
  resolveCheckoutDisclosure: CheckoutDisclosureResolver;
  sha256Hasher: Sha256Hasher;
};

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

export function hasInitialSubscriptionConsentMarker(payload: unknown): boolean {
  const session = asRecord(payload);
  return (
    Object.keys(asRecord(session.metadata)).some((key) =>
      key.startsWith('renewal_'),
    ) || asRecord(session.consent).terms_of_service === 'accepted'
  );
}

function expandableId(value: string | { id: string }): string {
  return typeof value === 'string' ? value : value.id;
}

function trialDate(seconds: number | null | undefined): Date | null {
  return seconds == null ? null : new Date(seconds * MS_PER_SECOND);
}

function checkoutPeriod(
  subscription: RetrievedStripeSubscription['subscription'],
  variant: string,
  datedTrial: boolean,
  sessionTrialEnd: string | undefined,
): CheckoutConsentFacts['period'] {
  const { trial_start, trial_end, items } = subscription;
  if (datedTrial) {
    return {
      kind: 'dated_trial',
      startedAt: trialDate(trial_start),
      endsAt: verifiedTrialEnd(sessionTrialEnd, subscription),
    };
  }
  if (variant !== 'standard') {
    return {
      kind: 'undated_trial',
      registeredDuration: variant === 'trial:7',
      startedAt: trialDate(trial_start),
      endsAt: trialDate(trial_end),
    };
  }
  const start = stripeTimestampSchema.safeParse(
    // Stryker disable next-line OptionalChaining: the subscription schema requires at least one item.
    items.data[0]?.current_period_start,
  );
  return {
    kind: 'paid',
    currentPeriodStart: start.success
      ? new Date(start.data * MS_PER_SECOND)
      : null,
    hasTrialDates: trial_start != null || trial_end != null,
  };
}

function verifyConsent(
  input: Reading,
  datedTrial: boolean,
): CheckoutConsentResult {
  const payload = input.event.data.object;
  if (!hasInitialSubscriptionConsentMarker(payload)) {
    return { kind: 'unusable', datedTrial, reason: 'consent_marker_missing' };
  }
  const parsed =
    stripeSubscriptionCheckoutConsentSessionSchema.safeParse(payload);
  if (!parsed.success) {
    return { kind: 'unusable', datedTrial, reason: 'consent_evidence_invalid' };
  }

  const session = parsed.data;
  const { metadata } = session;
  const { observation: update, subscription } = input.retrieved;
  const period = checkoutPeriod(
    subscription,
    metadata.checkout_variant,
    datedTrial,
    metadata.renewal_trial_end,
  );
  const terms = {
    amountCents: Number(metadata.renewal_amount_cents),
    termsVersion: metadata.renewal_terms_version,
    termsHash: metadata.renewal_terms_hash,
    cancellationMethod: metadata.renewal_cancellation_method,
  };
  const inline = metadata.renewal_disclosure_snapshot;
  const offer = {
    disclosureVersion: metadata.renewal_disclosure_version,
    plan: update.plan,
    terms,
  };
  // A broken exact-end marker can never select an older, undated offer.
  const disclosureSnapshot =
    period.kind === 'dated_trial'
      ? period.endsAt
        ? input.resolveCheckoutDisclosure({
            ...offer,
            variant: period.kind,
            trialEndsAt: period.endsAt,
          })
        : null
      : input.resolveCheckoutDisclosure({
          ...offer,
          variant: period.kind === 'paid' ? 'standard' : period.kind,
          inline: inline !== undefined,
        });
  const matched =
    disclosureSnapshot !== null &&
    (inline === undefined
      ? input.sha256Hasher.hash(disclosureSnapshot) ===
        metadata.renewal_disclosure_hash
      : inline === disclosureSnapshot);
  return decideCheckoutConsent({
    offer: {
      checkoutSessionId: session.id,
      userId: metadata.renewal_user_id,
      externalCustomerId: expandableId(session.customer),
      externalSubscriptionId: expandableId(session.subscription),
      plan: metadata.renewal_plan,
      currency: metadata.renewal_currency,
      frequency: metadata.renewal_frequency,
      disclosureVersion: metadata.renewal_disclosure_version,
      ...terms,
    },
    clientReferenceId: session.client_reference_id,
    subscription: update,
    acceptedAt: input.acceptedAt,
    disclosureSnapshot: matched ? disclosureSnapshot : null,
    itemCount: subscription.items.data.length,
    period,
  });
}

export function readCompletedSubscriptionCheckout(input: Reading): Completion {
  const { event, retrieved } = input;
  const session = asRecord(event.data.object);
  const sessionId =
    typeof session.id === 'string' && session.id.length > 0 ? session.id : null;
  const consent = verifyConsent(
    input,
    wasSoldWithExactTrialEnd(
      asRecord(session.metadata),
      retrieved.subscription,
    ),
  );
  if (consent.kind === 'unusable') {
    input.logger.warn(
      {
        eventId: event.id,
        type: event.type,
        sessionId,
        reason: consent.reason,
      },
      consent.reason === 'consent_marker_missing'
        ? 'Stripe subscription Checkout completed without consent evidence'
        : 'Stripe subscription Checkout completed without usable consent evidence',
    );
  }
  // BUG-343: only a customer's own subscription Checkout can trigger its sweep.
  return {
    sessionId,
    externalCustomerId:
      session.mode === 'subscription' &&
      session.customer === retrieved.observation.externalCustomerId
        ? retrieved.observation.externalCustomerId
        : null,
    consent,
  };
}
