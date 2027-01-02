import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApplicationConflictReasons,
  ApplicationError,
} from '@/src/application/errors';
import type {
  TrialCheckoutConsentQuery,
  TrialPaymentMethodSetupOperationInput,
} from '@/src/application/ports/repositories';
import {
  FakeLogger,
  FakePaymentGateway,
  FakeRenewalConsentRecordRepository,
  FakeStripeCustomerRepository,
  FakeSubscriptionRepository,
  FakeTrialPaymentMethodSetupOperationRepository,
} from '@/src/application/test-helpers/fakes';
import { createTestTrialCheckoutConsent } from '@/src/application/test-helpers/trial-checkout-consent';
import { createSubscription } from '@/src/domain/test-helpers';
import { CreateTrialPaymentMethodSetupSessionUseCase } from './create-trial-payment-method-setup-session';

const userId = 'user_1';
const trialEndsAt = new Date('2026-08-13T12:00:00Z');

// A correct page can meet this one, so it carries a reason. Any other refused
// input means that the page is broken (DEBT-559).
const OFFER_CHANGED = {
  code: 'VALIDATION_ERROR',
  details: { reason: ApplicationConflictReasons.SubscriptionOfferChanged },
};

class FailingSetupOperationRepository extends FakeTrialPaymentMethodSetupOperationRepository {
  override async createPending(
    _input: TrialPaymentMethodSetupOperationInput,
  ): Promise<never> {
    throw new ApplicationError(
      'CONFLICT',
      'raw provider detail user@example.com',
    );
  }
}

function createPaymentGateway() {
  return new FakePaymentGateway({
    externalCustomerId: 'cus_unused',
    checkoutUrl: 'https://stripe/checkout',
    trialSetupSessionId: 'cs_setup_123',
    trialSetupUrl: 'https://stripe/setup',
    portalUrl: 'https://stripe/portal',
    webhookResult: { eventId: 'evt_1', type: 'checkout.session.completed' },
  });
}

async function createUseCase(input?: {
  status?: 'inTrial' | 'active';
  currentPeriodEnd?: Date;
  cancelAtPeriodEnd?: boolean;
  operations?: FakeTrialPaymentMethodSetupOperationRepository;
  renewalConsents?: FakeRenewalConsentRecordRepository;
  logger?: FakeLogger;
  /** Without one, the subscription row has no Stripe subscription id. */
  externalSubscriptionId?: string | null;
  /** Without one, the user has no Stripe customer mapping. */
  stripeCustomerId?: string | null;
  /** The plan the renewal terms describe, when not the subscription's. */
  termsPlan?: 'monthly' | 'annual';
  /** Leaves the use case on its default clock, the system clock. */
  systemClock?: boolean;
  /** The trial end checkout recorded consent for; null records none. */
  consentTrialEndsAt?: Date | null;
  consentPlan?: 'monthly' | 'annual';
  consentUserId?: string;
}) {
  const subscription = createSubscription({
    userId,
    plan: 'monthly',
    status: input?.status ?? 'inTrial',
    currentPeriodEnd: input?.currentPeriodEnd ?? trialEndsAt,
    cancelAtPeriodEnd: input?.cancelAtPeriodEnd ?? false,
  });
  const externalSubscriptionId =
    input?.externalSubscriptionId === undefined
      ? 'sub_123'
      : input.externalSubscriptionId;
  const subscriptions = new FakeSubscriptionRepository([
    externalSubscriptionId === null
      ? subscription
      : { subscription, externalSubscriptionId },
  ]);
  const stripeCustomers = new FakeStripeCustomerRepository();
  const stripeCustomerId =
    input?.stripeCustomerId === undefined ? 'cus_123' : input.stripeCustomerId;
  if (stripeCustomerId !== null) {
    await stripeCustomers.insert(userId, stripeCustomerId);
  }
  const operations =
    input?.operations ?? new FakeTrialPaymentMethodSetupOperationRepository();
  const logger = input?.logger ?? new FakeLogger();
  const payments = createPaymentGateway();
  const renewalConsents =
    input?.renewalConsents ?? new FakeRenewalConsentRecordRepository();
  const consentTrialEndsAt =
    input?.consentTrialEndsAt === undefined
      ? (input?.currentPeriodEnd ?? trialEndsAt)
      : input.consentTrialEndsAt;
  if (consentTrialEndsAt) {
    await renewalConsents.save(
      createTestTrialCheckoutConsent({
        userId: input?.consentUserId ?? userId,
        plan: input?.consentPlan ?? 'monthly',
        externalCustomerId: 'cus_123',
        externalSubscriptionId: 'sub_123',
        trialEndsAt: consentTrialEndsAt,
      }),
    );
  }
  const useCase = new CreateTrialPaymentMethodSetupSessionUseCase(
    subscriptions,
    stripeCustomers,
    operations,
    renewalConsents,
    payments,
    (plan, endsAt) => ({
      plan: input?.termsPlan ?? plan,
      amountCents: plan === 'monthly' ? 2900 : 19900,
      currency: 'usd',
      frequency: plan === 'monthly' ? 'month' : 'year',
      disclosureSnapshot: `Exact renewal disclosure for ${endsAt.toISOString()}.`,
      disclosureVersion: '2026-08-05',
      termsVersion: '2026-08-05',
      termsHash: 'terms-hash',
      cancellationMethod:
        'Billing page in the app or support@addictionboards.com',
    }),
    logger,
    input?.systemClock ? undefined : () => new Date('2026-08-06T12:00:00Z'),
  );

  return { logger, operations, payments, subscriptions, useCase };
}

describe('CreateTrialPaymentMethodSetupSessionUseCase', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('creates a customer-less setup Session and persists the exact pending snapshot', async () => {
    const { operations, payments, useCase } = await createUseCase();

    await expect(
      useCase.execute({
        userId,
        termsShownTo: userId,
        expectedPlan: 'monthly' as const,
        expectedDisclosureVersion: '2026-08-05',
        expectedTrialEndsAt: trialEndsAt,
        email: 'learner@example.com',
        successUrl:
          'https://app.example.com/app/billing?trial_payment_method=success&session_id={CHECKOUT_SESSION_ID}',
        cancelUrl:
          'https://app.example.com/app/billing?trial_payment_method=cancel',
      }),
    ).resolves.toEqual({ url: 'https://stripe/setup' });

    expect(payments.trialSetupInputs).toEqual([
      {
        userId,
        email: 'learner@example.com',
        externalCustomerId: 'cus_123',
        externalSubscriptionId: 'sub_123',
        plan: 'monthly',
        amountCents: 2900,
        currency: 'usd',
        frequency: 'month',
        trialEndsAt,
        disclosureSnapshot:
          'Exact renewal disclosure for 2026-08-13T12:00:00.000Z.',
        disclosureVersion: '2026-08-05',
        termsVersion: '2026-08-05',
        termsHash: 'terms-hash',
        cancellationMethod:
          'Billing page in the app or support@addictionboards.com',
        successUrl:
          'https://app.example.com/app/billing?trial_payment_method=success&session_id={CHECKOUT_SESSION_ID}',
        cancelUrl:
          'https://app.example.com/app/billing?trial_payment_method=cancel',
      },
    ]);
    await expect(operations.findBySessionId('cs_setup_123')).resolves.toEqual(
      expect.objectContaining({
        sessionId: 'cs_setup_123',
        userId,
        stripeCustomerId: 'cus_123',
        stripeSubscriptionId: 'sub_123',
        disclosureSnapshot:
          'Exact renewal disclosure for 2026-08-13T12:00:00.000Z.',
        cancellationMethod:
          'Billing page in the app or support@addictionboards.com',
        status: 'pending',
      }),
    );
  });

  it('replays the same Session id without changing the pending snapshot', async () => {
    const { operations, useCase } = await createUseCase();
    const input = {
      userId,
      termsShownTo: userId,
      expectedPlan: 'monthly' as const,
      expectedDisclosureVersion: '2026-08-05',
      expectedTrialEndsAt: trialEndsAt,
      email: 'learner@example.com',
      successUrl: 'https://app.example.com/success',
      cancelUrl: 'https://app.example.com/cancel',
    };

    const first = await useCase.execute(input);
    const replay = await useCase.execute(input);

    expect(first).toEqual({ url: 'https://stripe/setup' });
    expect(replay).toEqual(first);

    await expect(operations.findBySessionId('cs_setup_123')).resolves.toEqual({
      sessionId: 'cs_setup_123',
      userId,
      stripeCustomerId: 'cus_123',
      stripeSubscriptionId: 'sub_123',
      plan: 'monthly',
      amountCents: 2900,
      currency: 'usd',
      frequency: 'month',
      trialEndsAt,
      disclosureSnapshot:
        'Exact renewal disclosure for 2026-08-13T12:00:00.000Z.',
      disclosureVersion: '2026-08-05',
      termsVersion: '2026-08-05',
      termsHash: 'terms-hash',
      cancellationMethod:
        'Billing page in the app or support@addictionboards.com',
      status: 'pending',
      claimId: null,
      claimedAt: null,
      stripePaymentMethodId: null,
      paymentMethodAttachedAt: null,
      subscriptionDefaultSetAt: null,
      completedAt: null,
      terminalAt: null,
      terminalReason: null,
      expiredAt: null,
    });
  });

  // DEBT-414 F03b: a page loaded before the terms changed must not record
  // consent to text the learner never saw.
  it('refuses before Stripe when the displayed add-card terms are not the current ones', async () => {
    const { operations, payments, useCase } = await createUseCase();

    await expect(
      useCase.execute({
        userId,
        termsShownTo: userId,
        expectedPlan: 'monthly' as const,
        expectedDisclosureVersion: '2026-01-01',
        expectedTrialEndsAt: trialEndsAt,
        email: 'learner@example.com',
        successUrl: 'https://app.example.com/app/billing',
        cancelUrl: 'https://app.example.com/app/billing',
      }),
    ).rejects.toMatchObject(OFFER_CHANGED);
    expect(payments.trialSetupInputs).toEqual([]);
    await expect(
      operations.findBySessionId('cs_setup_123'),
    ).resolves.toBeNull();
  });

  it('refuses another displayed plan even when both trials end at the same instant', async () => {
    const { payments, useCase } = await createUseCase();
    await expect(
      useCase.execute({ ...setupInput, expectedPlan: 'annual' }),
    ).rejects.toMatchObject(OFFER_CHANGED);
    expect(payments.trialSetupInputs).toEqual([]);
  });

  // BUG-411: trial ends are whole minutes, so two people can share one.
  it('refuses terms that someone else was shown, even with the same plan and end', async () => {
    const { payments, useCase } = await createUseCase();
    await expect(
      useCase.execute({ ...setupInput, termsShownTo: 'another-user' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(payments.trialSetupInputs).toEqual([]);
  });

  it.each([
    ['a different plan', { consentPlan: 'annual' }],
    ['a different buyer', { consentUserId: 'another-user' }],
  ] as const)(
    'refuses checkout consent for %s with the same end',
    {
      meta: {
        ruleProof: {
          file: 'src/application/use-cases/create-trial-payment-method-setup-session.test.ts',
          title: 'refuses checkout consent for %s with the same end',
        },
      },
    },
    async (_case, mismatch) => {
      const { payments, useCase } = await createUseCase(mismatch);
      await expect(useCase.execute(setupInput)).rejects.toMatchObject({
        code: 'CONFLICT',
        message: 'The trial has no matching consent from checkout',
      });
      expect(payments.trialSetupInputs).toEqual([]);
    },
  );

  // DEBT-414 F19b: the terms name the instant the trial ends, so a page that
  // showed another instant must not record consent to this one.
  it('refuses before Stripe when the displayed trial end is not the current one', async () => {
    const { payments, useCase } = await createUseCase();

    await expect(
      useCase.execute({
        ...setupInput,
        expectedTrialEndsAt: new Date(trialEndsAt.getTime() + 1000),
      }),
    ).rejects.toMatchObject(OFFER_CHANGED);
    expect(payments.trialSetupInputs).toEqual([]);
  });

  // DEBT-414 F19b: a trial is converted to a paid plan only when checkout's
  // consent, naming this trial's end, is on record.
  it.each([
    ['no consent', null],
    ['consent to another trial end', new Date('2026-08-12T12:00:00Z')],
  ])(
    'refuses before Stripe when checkout recorded %s for the trial',
    async (_case, consentTrialEndsAt) => {
      const { operations, payments, useCase } = await createUseCase({
        consentTrialEndsAt,
      });

      await expect(useCase.execute(setupInput)).rejects.toEqual(
        new ApplicationError(
          'CONFLICT',
          'The trial has no matching consent from checkout',
        ),
      );
      expect(payments.trialSetupInputs).toEqual([]);
      expect(operations.snapshot()).toEqual([]);
    },
  );

  it('fails closed when the local subscription is not an unexpired trial', async () => {
    const active = await createUseCase({ status: 'active' });
    const expired = await createUseCase({
      currentPeriodEnd: new Date('2026-08-06T11:59:59Z'),
    });
    const lastMinute = await createUseCase({
      currentPeriodEnd: new Date('2026-08-06T12:00:59Z'),
    });
    const input = {
      userId,
      termsShownTo: userId,
      expectedPlan: 'monthly' as const,
      expectedDisclosureVersion: '2026-08-05',
      expectedTrialEndsAt: trialEndsAt,
      email: 'learner@example.com',
      successUrl: 'https://app.example.com/success',
      cancelUrl: 'https://app.example.com/cancel',
    };

    await expect(active.useCase.execute(input)).rejects.toEqual(
      new ApplicationError(
        'CONFLICT',
        'An unexpired trial is required to add a payment method',
      ),
    );
    await expect(expired.useCase.execute(input)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    await expect(lastMinute.useCase.execute(input)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect(active.payments.trialSetupInputs).toEqual([]);
    expect(expired.payments.trialSetupInputs).toEqual([]);
    expect(lastMinute.payments.trialSetupInputs).toEqual([]);
  });

  // BUG-364 (DEBT-414 F22): a page loaded before a portal cancellation can
  // still submit the add-card form; the renewal it would consent to is gone.
  it('refuses before Stripe when the trial has a scheduled cancellation', async () => {
    const { payments, useCase } = await createUseCase({
      cancelAtPeriodEnd: true,
    });

    await expect(
      useCase.execute({
        userId,
        termsShownTo: userId,
        expectedPlan: 'monthly' as const,
        expectedDisclosureVersion: '2026-08-05',
        expectedTrialEndsAt: trialEndsAt,
        email: 'learner@example.com',
        successUrl: 'https://app.example.com/success',
        cancelUrl: 'https://app.example.com/cancel',
      }),
    ).rejects.toEqual(
      new ApplicationError(
        'CONFLICT',
        'A trial with a scheduled cancellation cannot add a payment method',
      ),
    );
    expect(payments.trialSetupInputs).toEqual([]);
  });

  it('logs only a safe error code when operation persistence fails', async () => {
    const operations = new FailingSetupOperationRepository();
    const logger = new FakeLogger();
    const { useCase } = await createUseCase({ operations, logger });

    await expect(
      useCase.execute({
        userId,
        termsShownTo: userId,
        expectedPlan: 'monthly' as const,
        expectedDisclosureVersion: '2026-08-05',
        expectedTrialEndsAt: trialEndsAt,
        email: 'learner@example.com',
        successUrl: 'https://app.example.com/success',
        cancelUrl: 'https://app.example.com/cancel',
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    expect(logger.errorCalls).toEqual([
      {
        context: { sessionId: 'cs_setup_123', errorCode: 'CONFLICT' },
        msg: 'Failed to persist trial payment-method setup operation',
      },
    ]);
    expect(JSON.stringify(logger.errorCalls)).not.toContain(
      'raw provider detail user@example.com',
    );
  });

  const setupInput = {
    userId,
    termsShownTo: userId,
    expectedPlan: 'monthly' as const,
    expectedDisclosureVersion: '2026-08-05',
    expectedTrialEndsAt: trialEndsAt,
    email: 'learner@example.com',
    successUrl: 'https://app.example.com/success',
    cancelUrl: 'https://app.example.com/cancel',
  };

  it('fails closed when the user has no subscription', async () => {
    const payments = createPaymentGateway();
    const useCase = new CreateTrialPaymentMethodSetupSessionUseCase(
      new FakeSubscriptionRepository(),
      new FakeStripeCustomerRepository(),
      new FakeTrialPaymentMethodSetupOperationRepository(),
      new FakeRenewalConsentRecordRepository(),
      payments,
      () => {
        throw new Error('No renewal terms are needed without a trial');
      },
      new FakeLogger(),
      () => new Date('2026-08-06T12:00:00Z'),
    );

    await expect(useCase.execute(setupInput)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect(payments.trialSetupInputs).toEqual([]);
  });

  it('does not start a Stripe setup when the consent lookup reaches the last minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-08-13T11:58:59Z'));
    class SlowConsentLookup extends FakeRenewalConsentRecordRepository {
      override async hasTrialCheckoutConsent(query: TrialCheckoutConsentQuery) {
        const found = await super.hasTrialCheckoutConsent(query);
        vi.setSystemTime(new Date('2026-08-13T11:59:00.001Z'));
        return found;
      }
    }
    const { useCase, payments, operations } = await createUseCase({
      systemClock: true,
      renewalConsents: new SlowConsentLookup(),
    });

    await expect(useCase.execute(setupInput)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect(payments.trialSetupInputs).toEqual([]);
    expect(operations.snapshot()).toEqual([]);
  });

  it('withholds the URL if the final write reaches the last minute and keeps the snapshot for the expiry webhook', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-08-13T11:58:59Z'));
    class SlowPendingWrite extends FakeTrialPaymentMethodSetupOperationRepository {
      override async createPending(
        input: TrialPaymentMethodSetupOperationInput,
      ) {
        await super.createPending(input);
        vi.setSystemTime(new Date('2026-08-13T11:59:00.001Z'));
      }
    }
    const { useCase, payments, operations, logger } = await createUseCase({
      systemClock: true,
      operations: new SlowPendingWrite(),
    });

    await expect(useCase.execute(setupInput)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect(payments.trialSetupInputs).toHaveLength(1);
    await expect(
      operations.findBySessionId('cs_setup_123'),
    ).resolves.toMatchObject({
      status: 'pending',
      trialEndsAt,
      subscriptionDefaultSetAt: null,
    });
    expect(logger.errorCalls).toEqual([]);
  });

  // Frozen a minute before the trial ends, the system clock admits the
  // request; frozen at the trial's end, it refuses it.
  it('reads the system clock when none is injected', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-08-13T11:59:00Z'));
    const inside = await createUseCase({ systemClock: true });
    await expect(inside.useCase.execute(setupInput)).resolves.toEqual({
      url: 'https://stripe/setup',
    });

    vi.setSystemTime(trialEndsAt);
    const ended = await createUseCase({ systemClock: true });
    await expect(ended.useCase.execute(setupInput)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    expect(ended.payments.trialSetupInputs).toEqual([]);
  });

  it.each([
    ['Stripe subscription id', { externalSubscriptionId: null }],
    ['Stripe customer', { stripeCustomerId: null }],
  ] as const)(
    'fails before Stripe when the trial has no %s',
    async (_missing, identifiers) => {
      const { payments, useCase } = await createUseCase(identifiers);

      await expect(useCase.execute(setupInput)).rejects.toEqual(
        new ApplicationError(
          'INTERNAL_ERROR',
          'Trial billing identifiers are unavailable',
        ),
      );
      expect(payments.trialSetupInputs).toEqual([]);
    },
  );

  // The renewal terms are the disclosure the learner consents to; terms for
  // another plan would disclose the wrong price.
  it('refuses renewal terms for a plan other than the subscription’s', async () => {
    const { payments, useCase } = await createUseCase({ termsPlan: 'annual' });

    await expect(useCase.execute(setupInput)).rejects.toEqual(
      new ApplicationError(
        'INTERNAL_ERROR',
        'Trial renewal terms do not match the subscription plan',
      ),
    );
    expect(payments.trialSetupInputs).toEqual([]);
  });
});
