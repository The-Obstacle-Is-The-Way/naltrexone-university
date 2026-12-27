import { describe, expect, it } from 'vitest';
import type {
  TrialOffer,
  TrialOfferSigner,
} from '@/src/application/ports/trial-offer-signer';

const offer: TrialOffer = {
  userId: '11111111-1111-4111-8111-111111111111',
  plan: 'monthly',
  amountCents: 2900,
  currency: 'usd',
  frequency: 'month',
  disclosureVersion: 'test-disclosure',
  disclosureSnapshot: 'Synthetic dated trial disclosure.',
  termsVersion: 'test-terms',
  termsHash: 'a'.repeat(64),
  cancellationMethod: 'Synthetic billing route',
  trialEndsAt: new Date('2027-01-02T15:07:00.000Z'),
};

const changes: ReadonlyArray<[string, Partial<TrialOffer>]> = [
  ['buyer', { userId: '22222222-2222-4222-8222-222222222222' }],
  ['plan', { plan: 'annual' }],
  ['price', { amountCents: 100 }],
  ['frequency', { frequency: 'year' }],
  ['disclosure version', { disclosureVersion: 'other-disclosure' }],
  ['disclosure text', { disclosureSnapshot: 'Other text.' }],
  ['Terms version', { termsVersion: 'other-terms' }],
  ['Terms hash', { termsHash: 'b'.repeat(64) }],
  ['cancellation method', { cancellationMethod: 'Other route' }],
  ['trial end', { trialEndsAt: new Date('2027-01-02T15:08:00.000Z') }],
];

export function runTrialOfferSignerContract(
  implementation: string,
  createSigner: () => TrialOfferSigner,
): void {
  describe(`${implementation} trial offer signer contract`, () => {
    it('accepts its own signature of the same offer', () => {
      const signer = createSigner();

      expect(signer.verify({ ...offer }, signer.sign(offer))).toBe(true);
    });

    // The checkout controller accepts no other shape.
    it('signs with 64 lowercase hexadecimal characters', () => {
      expect(createSigner().sign(offer)).toMatch(/^[a-f0-9]{64}$/);
    });

    it.each(changes)(
      'refuses the signature once the %s changes',
      (_field, change) => {
        const signer = createSigner();

        expect(signer.verify({ ...offer, ...change }, signer.sign(offer))).toBe(
          false,
        );
      },
    );

    it.each(['', 'not-a-signature'])(
      'refuses the malformed signature %j without throwing',
      (signature) => {
        expect(createSigner().verify(offer, signature)).toBe(false);
      },
    );
  });
}
