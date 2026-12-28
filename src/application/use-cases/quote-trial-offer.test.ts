import { describe, expect, it } from 'vitest';
import { quoteTrialEnd } from '@/src/domain/services';
import type { RenewalTermsSnapshot } from '../ports/gateways';
import { FakeTrialOfferSigner } from '../test-helpers/fakes';
import { createTestRenewalTerms } from '../test-helpers/renewal-terms';
import { QuoteTrialOfferUseCase } from './quote-trial-offer';

const NOW = new Date('2026-12-25T14:07:30.000Z');

function datedTerms(
  plan: 'monthly' | 'annual',
  trialEndsAt: Date,
): RenewalTermsSnapshot {
  return {
    ...createTestRenewalTerms(plan, true),
    disclosureSnapshot: `Trial until ${trialEndsAt.toISOString()}.`,
  };
}

describe('QuoteTrialOfferUseCase', () => {
  it.each(['monthly', 'annual'] as const)(
    'quotes one buyer an exact, signed %s trial end',
    (plan) => {
      const signer = new FakeTrialOfferSigner();
      const quote = new QuoteTrialOfferUseCase(
        signer,
        () => NOW,
        datedTerms,
      ).execute({ userId: 'user-1', plan });

      expect(quote.trialEndsAt).toEqual(quoteTrialEnd(NOW));
      expect(quote.disclosureVersion).toBe(
        createTestRenewalTerms(plan, true).disclosureVersion,
      );
      expect(
        signer.verify(
          {
            ...datedTerms(plan, quote.trialEndsAt),
            userId: 'user-1',
            trialEndsAt: quote.trialEndsAt,
          },
          quote.signature,
        ),
      ).toBe(true);
    },
  );
});
