import type {
  CheckoutConsentResult,
  InitialSubscriptionConsent,
  SubscriptionObservation,
} from '@/src/application/ports/gateways';
import { DAY_MS } from '@/src/domain/services';

const HISTORICAL_TRIAL_MS = 7 * DAY_MS;

type CheckoutPeriod =
  | { kind: 'paid'; currentPeriodStart: Date | null; hasTrialDates: boolean }
  | { kind: 'dated_trial'; startedAt: Date | null; endsAt: Date | null }
  | {
      kind: 'undated_trial';
      startedAt: Date | null;
      endsAt: Date | null;
      registeredDuration: boolean;
    };

export type CheckoutConsentFacts = {
  offer: Omit<
    InitialSubscriptionConsent,
    'acceptedAt' | 'disclosureSnapshot' | 'trialEndsAt' | 'cancellationDeadline'
  >;
  clientReferenceId: string;
  subscription: SubscriptionObservation;
  acceptedAt: Date | undefined;
  // Only the registered text that matched the signed disclosure and terms.
  disclosureSnapshot: string | null;
  itemCount: number;
  // An exact-end trial gets a date only if both markers and the actual
  // trial agreed. An older trial must prove the original seven days here.
  period: CheckoutPeriod;
};

// DEBT-552: the accepted offer dates the agreement. The subscription
// describes service today and may already be in a later period.
export function decideCheckoutConsent(
  input: CheckoutConsentFacts,
): CheckoutConsentResult {
  const { offer, subscription, period, acceptedAt, disclosureSnapshot } = input;
  const refuse = (
    reason:
      | 'consent_identity_mismatch'
      | 'consent_trial_end_mismatch'
      | 'consent_disclosure_unverified'
      | 'consent_period_unverified',
  ): CheckoutConsentResult => ({
    kind: 'unusable',
    datedTrial: period.kind === 'dated_trial',
    reason,
  });
  if (
    offer.userId !== subscription.userId ||
    input.clientReferenceId !== subscription.userId ||
    offer.externalCustomerId !== subscription.externalCustomerId ||
    offer.externalSubscriptionId !== subscription.externalSubscriptionId ||
    offer.plan !== subscription.plan ||
    offer.frequency !== (subscription.plan === 'monthly' ? 'month' : 'year')
  )
    return refuse('consent_identity_mismatch');

  if (period.kind === 'dated_trial' && !period.endsAt)
    return refuse('consent_trial_end_mismatch');
  if (disclosureSnapshot === null)
    return refuse('consent_disclosure_unverified');
  if (
    !acceptedAt ||
    acceptedAt < subscription.startedAt ||
    input.itemCount !== 1
  )
    return refuse('consent_period_unverified');
  const accepted = { ...offer, acceptedAt, disclosureSnapshot };
  if (period.kind === 'paid') {
    const { currentPeriodStart } = period;
    const { currentPeriodEnd, startedAt } = subscription;
    if (
      !currentPeriodStart ||
      period.hasTrialDates ||
      subscription.status === 'inTrial' ||
      acceptedAt >= currentPeriodEnd
    ) {
      return refuse('consent_period_unverified');
    }
    if (currentPeriodStart.getTime() === startedAt.getTime()) {
      return {
        kind: 'verified',
        evidence: {
          ...accepted,
          trialEndsAt: null,
          cancellationDeadline: currentPeriodEnd,
        },
      };
    }
    if (
      currentPeriodStart <= acceptedAt ||
      currentPeriodStart >= currentPeriodEnd
    )
      return refuse('consent_period_unverified');
    // The signed fields can still be compared to an existing agreement.
    // The new deadline must never enter a recovered agreement.
    return {
      kind: 'unusable',
      reason: 'consent_paid_period_advanced',
      datedTrial: false,
      currentPeriodStart,
      offer: { ...accepted, trialEndsAt: null },
    };
  }

  const { startedAt, endsAt } = period;
  if (
    !startedAt ||
    !endsAt ||
    startedAt.getTime() !== subscription.startedAt.getTime() ||
    acceptedAt >= endsAt
  )
    return refuse('consent_period_unverified');
  if (
    period.kind === 'undated_trial' &&
    (!period.registeredDuration ||
      endsAt.getTime() - startedAt.getTime() !== HISTORICAL_TRIAL_MS)
  )
    return refuse('consent_period_unverified');
  return {
    kind: 'verified',
    evidence: {
      ...accepted,
      trialEndsAt: endsAt,
      cancellationDeadline: endsAt,
    },
  };
}
