import { describe, expect, it } from 'vitest';
import type { RenewalConsentRecordRepository } from '@/src/application/ports/repositories';
import { createTestTrialCheckoutConsent } from '@/src/application/test-helpers/trial-checkout-consent';
import type { NewRenewalConsentRecord } from '@/src/domain/entities';

type ConsentRepository = Pick<
  RenewalConsentRecordRepository,
  'hasTrialCheckoutConsent'
>;

export type TrialCheckoutConsentHarness = {
  /** Saves the record for a user of its own and returns the repository. */
  seed(
    createRecord: (userId: string) => NewRenewalConsentRecord,
  ): Promise<ConsentRepository>;
};

const trialEndsAt = new Date('2026-12-31T18:07:00Z');

function trialConsent(
  userId: string,
  externalSubscriptionId: string,
  input: { source?: 'checkout' | 'setup'; trialEndsAt?: Date | null } = {},
): NewRenewalConsentRecord {
  const consent = createTestTrialCheckoutConsent({
    userId,
    externalCustomerId: `cus_${crypto.randomUUID().replaceAll('-', '')}`,
    externalSubscriptionId,
    trialEndsAt,
  });
  return {
    ...consent,
    ...(input.source === 'setup'
      ? {
          consentSource: 'stripe_setup',
          setupSessionId: consent.checkoutSessionId,
          checkoutSessionId: null,
        }
      : {}),
    ...(input.trialEndsAt === undefined
      ? {}
      : { trialEndsAt: input.trialEndsAt }),
  };
}

/** DEBT-414 F19b: the evidence a trial needs before a card can be saved on it. */
export function runTrialCheckoutConsentContract(
  adapter: string,
  createHarness: () => TrialCheckoutConsentHarness,
): void {
  describe(`${adapter} trial checkout consent contract`, () => {
    const newSubscriptionId = () =>
      `sub_${crypto.randomUUID().replaceAll('-', '')}`;

    it('finds the consent checkout recorded for that subscription and trial end', async () => {
      const externalSubscriptionId = newSubscriptionId();
      const repository = await createHarness().seed((userId) =>
        trialConsent(userId, externalSubscriptionId),
      );

      await expect(
        repository.hasTrialCheckoutConsent({
          externalSubscriptionId,
          trialEndsAt: new Date(trialEndsAt),
        }),
      ).resolves.toBe(true);
    });

    it.each([
      ['a trial that ends a second later', { asked: '2026-12-31T18:07:01Z' }],
      ['another subscription', { asksOtherSubscription: true }],
      ['consent given while adding a card', { source: 'setup' }],
      ['a checkout without a trial', { trialEndsAt: null }],
    ] as const)('does not count %s', async (_case, input) => {
      const externalSubscriptionId = newSubscriptionId();
      const repository = await createHarness().seed((userId) =>
        trialConsent(userId, externalSubscriptionId, {
          ...('source' in input ? { source: input.source } : {}),
          ...('trialEndsAt' in input ? { trialEndsAt: input.trialEndsAt } : {}),
        }),
      );

      await expect(
        repository.hasTrialCheckoutConsent({
          externalSubscriptionId:
            'asksOtherSubscription' in input
              ? newSubscriptionId()
              : externalSubscriptionId,
          trialEndsAt: 'asked' in input ? new Date(input.asked) : trialEndsAt,
        }),
      ).resolves.toBe(false);
    });
  });
}
