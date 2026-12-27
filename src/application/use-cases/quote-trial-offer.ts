import { quoteTrialEnd } from '@/src/domain/services';
import type { SubscriptionPlan } from '@/src/domain/value-objects';
import type { RenewalTermsSnapshot } from '../ports/gateways';
import type { TrialOfferSigner } from '../ports/trial-offer-signer';

export type QuoteTrialOfferInput = {
  userId: string;
  plan: SubscriptionPlan;
};

export type QuoteTrialOfferOutput = {
  trialEndsAt: Date;
  disclosureVersion: string;
  signature: string;
};

/**
 * DEBT-414 F19b: fixes the exact instant a trial offered now would end, and
 * signs it with every other term, so the form can post back only an offer
 * this server displayed to this buyer. It stores nothing: opening the page
 * commits the buyer to nothing.
 */
export class QuoteTrialOfferUseCase {
  constructor(
    private readonly signer: TrialOfferSigner,
    private readonly now: () => Date,
    private readonly getRenewalTerms: (
      plan: SubscriptionPlan,
      trialEndsAt: Date,
    ) => RenewalTermsSnapshot,
  ) {}

  execute(input: QuoteTrialOfferInput): QuoteTrialOfferOutput {
    const trialEndsAt = quoteTrialEnd(this.now());
    const terms = this.getRenewalTerms(input.plan, trialEndsAt);
    return {
      trialEndsAt,
      disclosureVersion: terms.disclosureVersion,
      signature: this.signer.sign({
        ...terms,
        userId: input.userId,
        trialEndsAt,
      }),
    };
  }
}
