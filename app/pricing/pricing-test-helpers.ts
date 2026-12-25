import { quotePlanTrialOffers } from '@/app/pricing/trial-offers';
import type { PlanTrialOffers } from '@/app/pricing/types';
import { createCheckoutRenewalTerms } from '@/lib/pricing-data';
import { FakeTrialOfferSigner } from '@/src/application/test-helpers/fakes';
import { QuoteTrialOfferUseCase } from '@/src/application/use-cases/quote-trial-offer';

export const PRICING_NOW = new Date('2026-12-25T14:07:30.000Z');

/** The real quote, with the page's real terms, at a fixed time. */
export function createTestTrialOfferQuote(
  now: Date = PRICING_NOW,
): QuoteTrialOfferUseCase {
  return new QuoteTrialOfferUseCase(
    new FakeTrialOfferSigner(),
    () => now,
    createCheckoutRenewalTerms,
  );
}

/** The offers the pricing page gives a signed-in, trial-eligible learner. */
export function createTestTrialOffers(now?: Date): PlanTrialOffers {
  return quotePlanTrialOffers(createTestTrialOfferQuote(now), 'user-1');
}
