import type { PlanTrialOffer, PlanTrialOffers } from '@/app/pricing/types';
import { createTrialConsent } from '@/lib/pricing-data';
import type { PricingPlan } from '@/lib/routes';
import type { QuoteTrialOfferUseCase } from '@/src/application/use-cases/quote-trial-offer';

export type TrialOfferQuote = Pick<QuoteTrialOfferUseCase, 'execute'>;

/** DEBT-414 F19b: the trial each plan would start for this learner now. */
export function quotePlanTrialOffers(
  quoteTrialOffer: TrialOfferQuote,
  userId: string,
): PlanTrialOffers {
  const offerFor = (plan: PricingPlan): PlanTrialOffer => {
    const { trialEndsAt, signature, disclosureVersion } =
      quoteTrialOffer.execute({ userId, plan });
    return {
      trialEndsAt: trialEndsAt.toISOString(),
      signature,
      disclosureVersion,
      consent: createTrialConsent(plan, trialEndsAt),
    };
  };
  return { monthly: offerFor('monthly'), annual: offerFor('annual') };
}
