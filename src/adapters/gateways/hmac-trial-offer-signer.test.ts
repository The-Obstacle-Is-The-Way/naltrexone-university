import { describe, expect, it } from 'vitest';
import type { TrialOffer } from '@/src/application/ports/trial-offer-signer';
import { runTrialOfferSignerContract } from '@/tests/shared/trial-offer-signer-contract';
import { HmacTrialOfferSigner } from './hmac-trial-offer-signer';
import { createStripeConsentStateSignature } from './stripe/stripe-consent-state';

const SECRET = 'trial-offer-test-secret-of-32-characters';

const offer: TrialOffer = {
  userId: '11111111-1111-4111-8111-111111111111',
  plan: 'annual',
  amountCents: 19900,
  currency: 'usd',
  frequency: 'year',
  disclosureVersion: 'test-disclosure',
  disclosureSnapshot: 'Synthetic dated trial disclosure.',
  termsVersion: 'test-terms',
  termsHash: 'a'.repeat(64),
  cancellationMethod: 'Synthetic billing route',
  trialEndsAt: new Date('2027-01-02T15:07:00.000Z'),
};

runTrialOfferSignerContract(
  'HmacTrialOfferSigner',
  () => new HmacTrialOfferSigner(SECRET),
);

describe('HmacTrialOfferSigner', () => {
  it('refuses a signature made with another secret', () => {
    const signature = new HmacTrialOfferSigner(
      'another-test-secret-of-32-characters',
    ).sign(offer);

    expect(new HmacTrialOfferSigner(SECRET).verify(offer, signature)).toBe(
      false,
    );
  });

  // The add-card consent state is signed with the same secret, so an offer
  // names its purpose and neither signature can stand in for the other.
  it('binds the signature to its purpose', () => {
    const withoutPurpose = createStripeConsentStateSignature(
      {
        user_id: offer.userId,
        plan: offer.plan,
        amount_cents: String(offer.amountCents),
        currency: offer.currency,
        frequency: offer.frequency,
        disclosure_version: offer.disclosureVersion,
        disclosure_snapshot: offer.disclosureSnapshot,
        terms_version: offer.termsVersion,
        terms_hash: offer.termsHash,
        cancellation_method: offer.cancellationMethod,
        trial_ends_at: offer.trialEndsAt.toISOString(),
      },
      SECRET,
    );

    expect(new HmacTrialOfferSigner(SECRET).verify(offer, withoutPurpose)).toBe(
      false,
    );
  });

  it('refuses to sign or verify without a configured secret', () => {
    const signer = new HmacTrialOfferSigner(undefined);

    expect(() => signer.sign(offer)).toThrow(
      'CONSENT_STATE_SECRET is not configured',
    );
    expect(() => signer.verify(offer, 'a'.repeat(64))).toThrow(
      'CONSENT_STATE_SECRET is not configured',
    );
  });
});
