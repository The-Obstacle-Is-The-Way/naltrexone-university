import { describe, expect, it } from 'vitest';
import {
  FakeSubscriptionRepository,
  FakeTrialPaymentMethodSetupOperationRepository,
} from '@/src/application/test-helpers/fakes';
import {
  seedTrialSetupOperation,
  type TrialSetupOperationStage,
} from '@/src/application/test-helpers/trial-payment-method-setup-operations';
import { createSubscription } from '@/src/domain/test-helpers';
import { CheckTrialCardSetupUseCase } from './check-trial-card-setup';

// DEBT-414 F19b: Billing tells a learner who returns from the add-card page
// what became of their card, including when it was refused.
describe('CheckTrialCardSetupUseCase', () => {
  const userId = crypto.randomUUID();
  const currentSubscription = 'sub_current';

  function createUseCase() {
    const operations = new FakeTrialPaymentMethodSetupOperationRepository();
    return {
      operations,
      useCase: new CheckTrialCardSetupUseCase(
        new FakeSubscriptionRepository([
          {
            subscription: createSubscription({ userId, status: 'inTrial' }),
            externalSubscriptionId: currentSubscription,
          },
        ]),
        operations,
      ),
    };
  }

  it.each([
    ['pending', { status: 'confirming' }],
    ['attached', { status: 'confirming' }],
    ['defaultSet', { status: 'confirming' }],
    ['completed', { status: 'saved' }],
    [
      'terminalAfterDefault',
      { status: 'refused', reason: 'trial_cancellation_scheduled' },
    ],
  ] satisfies [TrialSetupOperationStage, unknown][])(
    'reads an operation that is %s',
    async (stage, expected) => {
      const { operations, useCase } = createUseCase();
      await seedTrialSetupOperation(operations, {
        userId,
        stripeSubscriptionId: currentSubscription,
        stage,
      });

      await expect(useCase.execute({ userId })).resolves.toEqual(expected);
    },
  );

  it('reads a page that expired unfinished as none', async () => {
    const { operations, useCase } = createUseCase();
    await seedTrialSetupOperation(operations, {
      userId,
      stripeSubscriptionId: currentSubscription,
      stage: 'pending',
    });
    for (const { sessionId } of operations.snapshot()) {
      await operations.markExpired({ sessionId, expiredAt: new Date() });
    }

    await expect(useCase.execute({ userId })).resolves.toEqual({
      status: 'none',
    });
  });

  it('finds none for the current subscription or without one', async () => {
    const { operations, useCase } = createUseCase();
    await seedTrialSetupOperation(operations, {
      userId,
      stripeSubscriptionId: 'sub_earlier',
      stage: 'completed',
    });
    await expect(useCase.execute({ userId })).resolves.toEqual({
      status: 'none',
    });

    await expect(
      new CheckTrialCardSetupUseCase(
        new FakeSubscriptionRepository(),
        operations,
      ).execute({ userId }),
    ).resolves.toEqual({ status: 'none' });
  });
});
