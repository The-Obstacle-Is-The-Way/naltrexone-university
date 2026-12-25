import {
  type NewRenewalConsentRecord,
  newRenewalConsentRecord,
} from '@/src/domain/entities';
import { createTestRenewalTerms } from './renewal-terms';

/**
 * The consent a trial's checkout records, naming the trial's end. A card can
 * be saved on a trial only when this is on record (DEBT-414 F19b).
 */
export function createTestTrialCheckoutConsent(input: {
  userId: string;
  externalCustomerId: string;
  externalSubscriptionId: string;
  trialEndsAt: Date;
  plan?: 'monthly' | 'annual';
  checkoutSessionId?: string;
  acceptedAt?: Date;
}): NewRenewalConsentRecord {
  return newRenewalConsentRecord({
    ...createTestRenewalTerms(input.plan ?? 'monthly', true),
    termsHash: 'b'.repeat(64),
    userId: input.userId,
    consumerReference: 'a'.repeat(64),
    externalCustomerId: input.externalCustomerId,
    externalSubscriptionId: input.externalSubscriptionId,
    checkoutSessionId:
      input.checkoutSessionId ??
      `cs_${crypto.randomUUID().replaceAll('-', '')}`,
    setupSessionId: null,
    applicationSourceId: null,
    trialEndsAt: input.trialEndsAt,
    cancellationDeadline: input.trialEndsAt,
    consentSource: 'stripe_checkout',
    acceptedAt: input.acceptedAt ?? new Date('2026-08-05T12:00:00Z'),
    consentKind: 'initial_offer',
    priorAmountCents: null,
    proposedAmountCents: null,
    effectiveRenewalAt: null,
  });
}
