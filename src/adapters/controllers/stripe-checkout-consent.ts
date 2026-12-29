import { toConsumerReference } from '@/src/adapters/shared/consumer-reference';
import {
  evidenceMatchesExceptDeadline,
  immutableEvidenceMatches,
} from '@/src/adapters/shared/renewal-consent-evidence';
import { ApplicationError } from '@/src/application/errors';
import type {
  InitialSubscriptionConsent,
  RenewalConsentRecordRepository,
  SubscriptionObservation,
  WebhookEventResult,
} from '@/src/application/ports';
import { RecordRenewalConsentUseCase } from '@/src/application/use-cases';
import type {
  RenewalConsentRecord,
  RenewalConsentRecordInput,
} from '@/src/domain/entities';

type Completion = NonNullable<
  WebhookEventResult['completedSubscriptionCheckout']
>;
export type CheckoutOwnership = 'stored' | 'declined' | 'replaced' | 'mismatch';

type CheckoutReview = {
  kind: 'checkout_consent_unusable' | 'trial_consent_unusable';
  reason: string;
};

export type CheckoutConsentOutcome =
  | { kind: 'unchanged' }
  | { kind: 'recorded'; consent: RenewalConsentRecord }
  | { kind: 'review'; alert: CheckoutReview };

function consentFields(
  evidence: Omit<InitialSubscriptionConsent, 'cancellationDeadline'>,
  update: SubscriptionObservation,
  sessionId: string | null,
): Omit<RenewalConsentRecordInput, 'cancellationDeadline'> {
  if (
    evidence.checkoutSessionId !== sessionId ||
    evidence.userId !== update.userId ||
    evidence.externalCustomerId !== update.externalCustomerId ||
    evidence.externalSubscriptionId !== update.externalSubscriptionId ||
    evidence.plan !== update.plan
  ) {
    throw new ApplicationError(
      'CONFLICT',
      'Subscription Checkout consent changed during persistence',
    );
  }
  return {
    ...evidence,
    consumerReference: toConsumerReference(evidence.externalCustomerId),
    setupSessionId: null,
    applicationSourceId: null,
    consentSource: 'stripe_checkout',
    consentKind: 'initial_offer',
    priorAmountCents: null,
    proposedAmountCents: null,
    effectiveRenewalAt: null,
  };
}

function review(reason: string, datedTrial = false): CheckoutConsentOutcome {
  return {
    kind: 'review',
    alert: {
      kind: datedTrial ? 'trial_consent_unusable' : 'checkout_consent_unusable',
      reason,
    },
  };
}

// Called under the event lock and the subscription writer's user lock.
// Session identity also covers distinct Stripe event IDs for the same sale.
// A save or a new queue entry for an existing Session could conflict or
// send a second copy to an address that changed since the first delivery.
export async function recordCheckoutConsent(input: {
  repository: RenewalConsentRecordRepository;
  completion: Completion;
  update: SubscriptionObservation;
  ownership: CheckoutOwnership;
}): Promise<CheckoutConsentOutcome> {
  const { repository, completion, update, ownership } = input;
  const { consent, sessionId } = completion;
  const existing = sessionId
    ? await repository.findBySource({ checkoutSessionId: sessionId })
    : null;
  if (consent.kind === 'unusable') {
    if (consent.reason === 'consent_paid_period_advanced' && existing) {
      // A later period cannot supply the first deadline. Compare every
      // signed field and require the recorded deadline to precede or
      // coincide with the start of the later period.
      const accepted = consentFields(consent.offer, update, sessionId);
      return existing.cancellationDeadline > accepted.acceptedAt &&
        existing.cancellationDeadline <= consent.currentPeriodStart &&
        evidenceMatchesExceptDeadline(existing, accepted)
        ? { kind: 'unchanged' }
        : review('consent_source_conflict');
    }
    // Reserve the conversion alert for the trial the account still holds.
    // A rejected or replaced subscription still needs its own evidence review.
    return review(consent.reason, consent.datedTrial && ownership === 'stored');
  }

  const record = {
    ...consentFields(consent.evidence, update, sessionId),
    cancellationDeadline: consent.evidence.cancellationDeadline,
  };
  if (existing) {
    return immutableEvidenceMatches(existing, record)
      ? { kind: 'unchanged' }
      : review('consent_source_conflict');
  }
  if (ownership !== 'stored') return review(`subscription_${ownership}`);
  const saved = await new RecordRenewalConsentUseCase(repository).execute(
    record,
  );
  return { kind: 'recorded', consent: saved };
}
