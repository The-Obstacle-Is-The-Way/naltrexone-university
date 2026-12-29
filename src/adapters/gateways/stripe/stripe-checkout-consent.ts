import type { StripeClient } from '@/src/adapters/shared/stripe-types';
import type {
  CheckoutConsentResult,
  Logger,
  RenewalTermsSnapshot,
  Sha256Hasher,
  WebhookEventResult,
} from '@/src/application/ports';
import { DAY_MS, MS_PER_SECOND } from '@/src/domain/services';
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
type Refusal = Extract<CheckoutConsentResult, { kind: 'unusable' }>;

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

// The signed event dates acceptance. The subscription retrieve describes
// today. A later paid period cannot supply the original deadline. A trial
// retains its own dates even when it has converted to paid service.
const HISTORICAL_TRIAL_SECONDS = (7 * DAY_MS) / MS_PER_SECOND;

function originalPeriod(
  { subscription, observation }: RetrievedStripeSubscription,
  variant: string,
  acceptedAt: Date,
  datedEnd: Date | null,
):
  | { trialEndsAt: Date | null; cancellationDeadline: Date }
  | { currentPeriodStart: Date }
  | null {
  const { start_date, trial_start, trial_end, items } = subscription;
  if (acceptedAt < observation.startedAt || items.data.length !== 1) {
    return null;
  }
  if (variant === 'standard') {
    if (
      trial_start != null ||
      trial_end != null ||
      observation.status === 'inTrial' ||
      acceptedAt >= observation.currentPeriodEnd
    ) {
      return null;
    }
    const start = stripeTimestampSchema.safeParse(
      // Stryker disable next-line OptionalChaining: the schema requires items and the length check above leaves exactly one.
      items.data[0]?.current_period_start,
    );
    if (!start.success) return null;
    if (start.data === start_date) {
      return {
        trialEndsAt: null,
        cancellationDeadline: observation.currentPeriodEnd,
      };
    }
    // Only a period strictly after acceptance can explain a later replay.
    const currentPeriodStart = new Date(start.data * MS_PER_SECOND);
    if (
      currentPeriodStart <= acceptedAt ||
      currentPeriodStart >= observation.currentPeriodEnd
    ) {
      return null;
    }
    return { currentPeriodStart };
  }

  if (trial_start !== start_date) return null;
  let trialEndsAt = datedEnd;
  if (!trialEndsAt) {
    if (
      variant !== 'trial:7' ||
      trial_end !== trial_start + HISTORICAL_TRIAL_SECONDS
    ) {
      return null;
    }
    trialEndsAt = new Date(trial_end * MS_PER_SECOND);
  }
  if (acceptedAt >= trialEndsAt) return null;
  return { trialEndsAt, cancellationDeadline: trialEndsAt };
}

function verifyConsent(
  input: Reading,
  datedTrial: boolean,
): CheckoutConsentResult {
  const refuse = (
    reason: Exclude<Refusal['reason'], 'consent_paid_period_advanced'>,
  ): Refusal => ({
    kind: 'unusable',
    datedTrial,
    reason,
  });
  const payload = input.event.data.object;
  if (!hasInitialSubscriptionConsentMarker(payload)) {
    return refuse('consent_marker_missing');
  }
  const parsed =
    stripeSubscriptionCheckoutConsentSessionSchema.safeParse(payload);
  if (!parsed.success) return refuse('consent_evidence_invalid');

  const session = parsed.data;
  const { metadata } = session;
  const { observation: update, subscription } = input.retrieved;
  if (
    metadata.renewal_user_id !== update.userId ||
    session.client_reference_id !== update.userId ||
    expandableId(session.customer) !== update.externalCustomerId ||
    expandableId(session.subscription) !== update.externalSubscriptionId ||
    metadata.renewal_plan !== update.plan ||
    metadata.renewal_frequency !==
      (update.plan === 'monthly' ? 'month' : 'year')
  ) {
    return refuse('consent_identity_mismatch');
  }

  const datedEnd = verifiedTrialEnd(metadata.renewal_trial_end, subscription);
  if (datedTrial && !datedEnd) return refuse('consent_trial_end_mismatch');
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
  const disclosureSnapshot = input.resolveCheckoutDisclosure(
    datedEnd
      ? { ...offer, variant: 'dated_trial', trialEndsAt: datedEnd }
      : {
          ...offer,
          variant:
            metadata.checkout_variant === 'standard'
              ? 'standard'
              : 'undated_trial',
          inline: inline !== undefined,
        },
  );
  if (
    disclosureSnapshot === null ||
    (inline === undefined
      ? input.sha256Hasher.hash(disclosureSnapshot) !==
        metadata.renewal_disclosure_hash
      : inline !== disclosureSnapshot)
  ) {
    return refuse('consent_disclosure_unverified');
  }

  if (!input.acceptedAt) return refuse('consent_period_unverified');
  const period = originalPeriod(
    input.retrieved,
    metadata.checkout_variant,
    input.acceptedAt,
    datedEnd,
  );
  if (!period) return refuse('consent_period_unverified');
  const acceptedOffer = {
    checkoutSessionId: session.id,
    userId: update.userId,
    externalCustomerId: update.externalCustomerId,
    externalSubscriptionId: update.externalSubscriptionId,
    plan: update.plan,
    currency: metadata.renewal_currency,
    frequency: metadata.renewal_frequency,
    disclosureSnapshot,
    disclosureVersion: metadata.renewal_disclosure_version,
    acceptedAt: input.acceptedAt,
    ...terms,
  };
  if ('currentPeriodStart' in period) {
    return {
      kind: 'unusable',
      reason: 'consent_paid_period_advanced',
      datedTrial: false,
      currentPeriodStart: period.currentPeriodStart,
      offer: { ...acceptedOffer, trialEndsAt: null },
    };
  }
  return { kind: 'verified', evidence: { ...acceptedOffer, ...period } };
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
