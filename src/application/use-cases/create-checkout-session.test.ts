// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { createSubscription } from '@/src/domain/test-helpers';
import type { SubscriptionStatus } from '@/src/domain/value-objects';
import { ApplicationError } from '../errors';
import {
  CHECKOUT_NOW,
  createCheckoutPaymentGateway,
  createCheckoutUseCase,
  defaultCheckoutInput,
  displayedTrialOffer,
  getTestCheckoutTerms,
  TRIAL_ENDS_AT,
  trialCheckoutInput,
} from '../test-helpers/checkout-session-fixtures';
import {
  FakeLogger,
  FakeOperationalAlerts,
  FakePaymentGateway,
  FakeStripeCustomerRepository,
  FakeSubscriptionRepository,
  FakeTrialOfferSigner,
} from '../test-helpers/fakes';
import { CreateCheckoutSessionUseCase } from './create-checkout-session';

class SequencedFakePaymentGateway extends FakePaymentGateway {
  constructor(private readonly externalCustomerIds: string[]) {
    super({
      externalCustomerId: externalCustomerIds[0] ?? 'cus_unused',
      checkoutUrl: 'https://stripe/checkout',
      portalUrl: 'https://stripe/portal',
      webhookResult: { eventId: 'evt_1', type: 'checkout.session.completed' },
    });
  }

  override async createCustomer(
    input: Parameters<FakePaymentGateway['createCustomer']>[0],
    options?: Parameters<FakePaymentGateway['createCustomer']>[1],
  ) {
    this.customerInputs.push(input);
    this.customerOptions.push(options);

    const externalCustomerId = this.externalCustomerIds.shift();
    if (!externalCustomerId) {
      throw new Error('Missing external customer id test fixture');
    }

    return { externalCustomerId };
  }
}

class ConcurrentCreateRaceStripeCustomerRepository extends FakeStripeCustomerRepository {
  private initialMissCount = 0;
  private resolveBarrier: (() => void) | null = null;
  private readonly barrier = new Promise<void>((resolve) => {
    this.resolveBarrier = resolve;
  });

  override async findByUserId(
    userId: string,
  ): Promise<{ stripeCustomerId: string } | null> {
    const existing = await super.findByUserId(userId);
    if (existing) {
      return existing;
    }

    this.initialMissCount++;
    if (this.initialMissCount <= 2) {
      if (this.initialMissCount === 2) {
        this.resolveBarrier?.();
      }

      await this.barrier;
    }

    return null;
  }
}

class FailingInsertStripeCustomerRepository extends FakeStripeCustomerRepository {
  override async insert(): Promise<void> {
    throw new ApplicationError(
      'INTERNAL_ERROR',
      'Failed to persist Stripe customer mapping',
    );
  }
}

class EmptyAfterConflictStripeCustomerRepository extends FakeStripeCustomerRepository {
  override async findByUserId(_userId: string): Promise<null> {
    return null;
  }

  override async insert(): Promise<void> {
    throw new ApplicationError(
      'CONFLICT',
      'Stripe customer already exists with a different stripeCustomerId',
    );
  }
}

async function createCheckoutUseCaseWithCustomer(input: {
  status?: SubscriptionStatus;
  currentPeriodEnd?: Date;
}) {
  const paymentGateway = createCheckoutPaymentGateway();
  const stripeCustomers = new FakeStripeCustomerRepository();
  await stripeCustomers.insert('user-1', 'cus_existing');

  const subscriptions =
    input.status && input.currentPeriodEnd
      ? new FakeSubscriptionRepository([
          createSubscription({
            userId: 'user-1',
            status: input.status,
            currentPeriodEnd: input.currentPeriodEnd,
          }),
        ])
      : new FakeSubscriptionRepository();

  return {
    paymentGateway,
    useCase: new CreateCheckoutSessionUseCase(
      stripeCustomers,
      subscriptions,
      paymentGateway,
      new FakeLogger(),
      new FakeOperationalAlerts(),
      () => CHECKOUT_NOW,
      getTestCheckoutTerms,
      new FakeTrialOfferSigner(),
    ),
  };
}

describe('CreateCheckoutSessionUseCase', () => {
  it('allows checkout when local row is canceled even with future currentPeriodEnd', async () => {
    const { paymentGateway, useCase } = await createCheckoutUseCaseWithCustomer(
      {
        status: 'canceled',
        currentPeriodEnd: new Date('2026-03-01T00:00:00Z'),
      },
    );

    await expect(useCase.execute(defaultCheckoutInput)).resolves.toEqual({
      url: 'https://stripe/checkout',
    });

    expect(paymentGateway.checkoutInputs).toEqual([
      {
        userId: 'user-1',
        externalCustomerId: 'cus_existing',
        ...getTestCheckoutTerms('monthly', null),
        successUrl:
          'https://app.example.com/checkout/success?session_id={CHECKOUT_SESSION_ID}',
        cancelUrl: 'https://app.example.com/pricing?checkout=cancel',
      },
    ]);
    expect(paymentGateway.checkoutInputs[0]).not.toHaveProperty('trialEndsAt');
  });

  it('allows checkout when local row is paymentFailed even with future currentPeriodEnd', async () => {
    const { paymentGateway, useCase } = await createCheckoutUseCaseWithCustomer(
      {
        status: 'paymentFailed',
        currentPeriodEnd: new Date('2026-03-01T00:00:00Z'),
      },
    );

    await expect(useCase.execute(defaultCheckoutInput)).resolves.toEqual({
      url: 'https://stripe/checkout',
    });

    expect(paymentGateway.checkoutInputs).toHaveLength(1);
    expect(paymentGateway.checkoutInputs[0]).not.toHaveProperty('trialEndsAt');
  });

  it('continues to block checkout when local row is active with future currentPeriodEnd', async () => {
    const { paymentGateway, useCase } = await createCheckoutUseCaseWithCustomer(
      {
        status: 'active',
        currentPeriodEnd: new Date('2026-03-01T00:00:00Z'),
      },
    );

    await expect(useCase.execute(defaultCheckoutInput)).rejects.toMatchObject({
      code: 'ALREADY_SUBSCRIBED',
    });

    expect(paymentGateway.checkoutInputs).toEqual([]);
  });

  it('continues to block checkout when local row is pastDue with future currentPeriodEnd', async () => {
    const { paymentGateway, useCase } = await createCheckoutUseCaseWithCustomer(
      {
        status: 'pastDue',
        currentPeriodEnd: new Date('2026-03-01T00:00:00Z'),
      },
    );

    await expect(useCase.execute(defaultCheckoutInput)).rejects.toMatchObject({
      code: 'ALREADY_SUBSCRIBED',
    });

    expect(paymentGateway.checkoutInputs).toEqual([]);
  });

  it('continues to block checkout when local row is paused with future currentPeriodEnd', async () => {
    const { paymentGateway, useCase } = await createCheckoutUseCaseWithCustomer(
      {
        status: 'paused',
        currentPeriodEnd: new Date('2026-03-01T00:00:00Z'),
      },
    );

    await expect(useCase.execute(defaultCheckoutInput)).rejects.toMatchObject({
      code: 'ALREADY_SUBSCRIBED',
    });

    expect(paymentGateway.checkoutInputs).toEqual([]);
  });

  it('continues to allow checkout when no subscription row exists', async () => {
    const { paymentGateway, useCase } = await createCheckoutUseCaseWithCustomer(
      {},
    );

    await expect(useCase.execute(trialCheckoutInput)).resolves.toEqual({
      url: 'https://stripe/checkout',
    });

    expect(paymentGateway.checkoutInputs).toEqual([
      expect.objectContaining({
        userId: 'user-1',
        externalCustomerId: 'cus_existing',
        ...getTestCheckoutTerms('monthly', TRIAL_ENDS_AT),
        successUrl:
          'https://app.example.com/checkout/success?session_id={CHECKOUT_SESSION_ID}',
        cancelUrl: 'https://app.example.com/pricing?checkout=cancel',
        trialEndsAt: TRIAL_ENDS_AT,

        cancellationMethod:
          'Billing page in the app or support@addictionboards.com',
      }),
    ]);
  });

  it('continues to allow checkout when currentPeriodEnd is in the past', async () => {
    const { paymentGateway, useCase } = await createCheckoutUseCaseWithCustomer(
      {
        status: 'active',
        currentPeriodEnd: new Date('2026-01-01T00:00:00Z'),
      },
    );

    await expect(useCase.execute(defaultCheckoutInput)).resolves.toEqual({
      url: 'https://stripe/checkout',
    });

    expect(paymentGateway.checkoutInputs).toHaveLength(1);
    expect(paymentGateway.checkoutInputs[0]).not.toHaveProperty('trialEndsAt');
  });

  it('returns ALREADY_SUBSCRIBED when a subscription is still current', async () => {
    const { paymentGateway, useCase } = createCheckoutUseCase({
      subscriptions: new FakeSubscriptionRepository([
        createSubscription({
          userId: 'user-1',
          status: 'pastDue',
          currentPeriodEnd: new Date('2026-03-01T00:00:00Z'),
        }),
      ]),
    });

    await expect(useCase.execute(defaultCheckoutInput)).rejects.toEqual(
      new ApplicationError(
        'ALREADY_SUBSCRIBED',
        'Subscription already exists for this user',
      ),
    );

    expect(paymentGateway.customerInputs).toEqual([]);
    expect(paymentGateway.checkoutInputs).toEqual([]);
  });

  it('keeps blocking current subscriptions from starting another checkout', async () => {
    const paymentGateway = createCheckoutPaymentGateway();
    const subscriptions = new FakeSubscriptionRepository([
      createSubscription({
        userId: 'user-1',
        status: 'inTrial',
        currentPeriodEnd: new Date('2026-03-01T00:00:00Z'),
      }),
    ]);

    const useCase = new CreateCheckoutSessionUseCase(
      new FakeStripeCustomerRepository(),
      subscriptions,
      paymentGateway,
      new FakeLogger(),
      new FakeOperationalAlerts(),
      () => CHECKOUT_NOW,
      getTestCheckoutTerms,
      new FakeTrialOfferSigner(),
    );

    await expect(useCase.execute(defaultCheckoutInput)).rejects.toMatchObject({
      code: 'ALREADY_SUBSCRIBED',
    });

    expect(paymentGateway.customerInputs).toEqual([]);
    expect(paymentGateway.checkoutInputs).toEqual([]);
  });

  it('returns checkout URL when stripe customer mapping exists', async () => {
    const paymentGateway = new FakePaymentGateway({
      externalCustomerId: 'cus_should_not_be_used',
      checkoutUrl: 'https://stripe/checkout',
      portalUrl: 'https://stripe/portal',
      webhookResult: { eventId: 'evt_1', type: 'checkout.session.completed' },
    });

    const stripeCustomers = new FakeStripeCustomerRepository();
    await stripeCustomers.insert('user-1', 'cus_existing');

    const useCase = new CreateCheckoutSessionUseCase(
      stripeCustomers,
      new FakeSubscriptionRepository(),
      paymentGateway,
      new FakeLogger(),
      new FakeOperationalAlerts(),
      () => CHECKOUT_NOW,
      getTestCheckoutTerms,
      new FakeTrialOfferSigner(),
    );

    await expect(
      useCase.execute({
        userId: 'user-1',
        clerkUserId: null,
        email: 'user@example.com',
        plan: 'annual',
        successUrl:
          'https://app.example.com/checkout/success?session_id={CHECKOUT_SESSION_ID}',
        cancelUrl: 'https://app.example.com/pricing?checkout=cancel',
        expectedOffer: displayedTrialOffer('annual'),
      }),
    ).resolves.toEqual({ url: 'https://stripe/checkout' });

    expect(paymentGateway.customerInputs).toEqual([]);
    expect(paymentGateway.checkoutInputs).toEqual([
      {
        userId: 'user-1',
        externalCustomerId: 'cus_existing',
        ...getTestCheckoutTerms('annual', TRIAL_ENDS_AT),
        successUrl:
          'https://app.example.com/checkout/success?session_id={CHECKOUT_SESSION_ID}',
        cancelUrl: 'https://app.example.com/pricing?checkout=cancel',
        trialEndsAt: TRIAL_ENDS_AT,
      },
    ]);
  });

  it('returns checkout URL and creates stripe customer mapping when missing', async () => {
    const stripeCustomers = new FakeStripeCustomerRepository();
    const { paymentGateway, useCase } = createCheckoutUseCase({
      stripeCustomers,
    });

    await expect(useCase.execute(trialCheckoutInput)).resolves.toEqual({
      url: 'https://stripe/checkout',
    });

    await expect(stripeCustomers.findByUserId('user-1')).resolves.toEqual({
      stripeCustomerId: 'cus_new',
    });

    expect(paymentGateway.customerInputs).toEqual([
      {
        userId: 'user-1',
        clerkUserId: 'clerk-1',
        email: 'user@example.com',
      },
    ]);
    expect(paymentGateway.customerOptions).toEqual([
      { idempotencyKey: 'create_stripe_customer:user-1' },
    ]);
    expect(paymentGateway.checkoutInputs).toEqual([
      {
        userId: 'user-1',
        externalCustomerId: 'cus_new',
        ...getTestCheckoutTerms('monthly', TRIAL_ENDS_AT),
        successUrl:
          'https://app.example.com/checkout/success?session_id={CHECKOUT_SESSION_ID}',
        cancelUrl: 'https://app.example.com/pricing?checkout=cancel',
        trialEndsAt: TRIAL_ENDS_AT,
      },
    ]);
  });

  it('adopts winner mapping when concurrent create races on same user', async () => {
    const paymentGateway = new SequencedFakePaymentGateway([
      'cus_winner',
      'cus_orphan',
    ]);
    const stripeCustomers = new ConcurrentCreateRaceStripeCustomerRepository();

    const useCase = new CreateCheckoutSessionUseCase(
      stripeCustomers,
      new FakeSubscriptionRepository(),
      paymentGateway,
      new FakeLogger(),
      new FakeOperationalAlerts(),
      () => CHECKOUT_NOW,
      getTestCheckoutTerms,
      new FakeTrialOfferSigner(),
    );

    const input = {
      userId: 'user-1',
      clerkUserId: 'clerk-1',
      email: 'user@example.com',
      plan: 'monthly' as const,
      successUrl:
        'https://app.example.com/checkout/success?session_id={CHECKOUT_SESSION_ID}',
      cancelUrl: 'https://app.example.com/pricing?checkout=cancel',
      expectedOffer: displayedTrialOffer(),
    };

    await expect(
      Promise.all([useCase.execute(input), useCase.execute(input)]),
    ).resolves.toEqual([
      { url: 'https://stripe/checkout' },
      { url: 'https://stripe/checkout' },
    ]);

    await expect(stripeCustomers.findByUserId('user-1')).resolves.toEqual({
      stripeCustomerId: 'cus_winner',
    });

    expect(paymentGateway.customerInputs).toHaveLength(2);
    expect(paymentGateway.customerOptions).toEqual([
      { idempotencyKey: 'create_stripe_customer:user-1' },
      { idempotencyKey: 'create_stripe_customer:user-1' },
    ]);
    expect(paymentGateway.checkoutInputs).toEqual([
      {
        userId: 'user-1',
        externalCustomerId: 'cus_winner',
        ...getTestCheckoutTerms('monthly', TRIAL_ENDS_AT),
        successUrl:
          'https://app.example.com/checkout/success?session_id={CHECKOUT_SESSION_ID}',
        cancelUrl: 'https://app.example.com/pricing?checkout=cancel',
        trialEndsAt: TRIAL_ENDS_AT,
      },
      {
        userId: 'user-1',
        externalCustomerId: 'cus_winner',
        ...getTestCheckoutTerms('monthly', TRIAL_ENDS_AT),
        successUrl:
          'https://app.example.com/checkout/success?session_id={CHECKOUT_SESSION_ID}',
        cancelUrl: 'https://app.example.com/pricing?checkout=cancel',
        trialEndsAt: TRIAL_ENDS_AT,
      },
    ]);
  });

  it('logs orphaned customer at warn level when losing race', async () => {
    const paymentGateway = new SequencedFakePaymentGateway([
      'cus_winner',
      'cus_orphan',
    ]);
    const stripeCustomers = new ConcurrentCreateRaceStripeCustomerRepository();
    const logger = new FakeLogger();

    const useCase = new CreateCheckoutSessionUseCase(
      stripeCustomers,
      new FakeSubscriptionRepository(),
      paymentGateway,
      logger,
      new FakeOperationalAlerts(),
      () => CHECKOUT_NOW,
      getTestCheckoutTerms,
      new FakeTrialOfferSigner(),
    );

    const input = {
      userId: 'user-1',
      clerkUserId: 'clerk-1',
      email: 'user@example.com',
      plan: 'monthly' as const,
      successUrl:
        'https://app.example.com/checkout/success?session_id={CHECKOUT_SESSION_ID}',
      cancelUrl: 'https://app.example.com/pricing?checkout=cancel',
      expectedOffer: displayedTrialOffer(),
    };

    await Promise.all([useCase.execute(input), useCase.execute(input)]);

    expect(logger.warnCalls).toEqual([
      {
        context: {
          userId: 'user-1',
          canonicalStripeCustomerId: 'cus_winner',
          orphanedStripeCustomerId: 'cus_orphan',
        },
        msg: 'Discarded orphaned Stripe customer created during concurrent mapping race',
      },
    ]);
  });

  it('rethrows non-CONFLICT errors from insert', async () => {
    const stripeCustomers = new FailingInsertStripeCustomerRepository();
    const { paymentGateway, useCase } = createCheckoutUseCase({
      stripeCustomers,
    });

    await expect(useCase.execute(trialCheckoutInput)).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'Failed to persist Stripe customer mapping',
    });

    expect(paymentGateway.customerInputs).toHaveLength(1);
    expect(paymentGateway.checkoutInputs).toEqual([]);
  });

  it('throws INTERNAL_ERROR with CONFLICT cause when mapping is still missing after conflict reread', async () => {
    const stripeCustomers = new EmptyAfterConflictStripeCustomerRepository();
    const { paymentGateway, useCase } = createCheckoutUseCase({
      stripeCustomers,
    });

    const promise = useCase.execute(trialCheckoutInput);

    await expect(promise).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'Stripe customer mapping disappeared after conflict',
      cause: expect.objectContaining({
        code: 'CONFLICT',
        message:
          'Stripe customer already exists with a different stripeCustomerId',
      }),
    });

    await expect(stripeCustomers.findByUserId('user-1')).resolves.toBeNull();
    expect(paymentGateway.customerInputs).toHaveLength(1);
    expect(paymentGateway.checkoutInputs).toEqual([]);
  });

  it('allows checkout when the current period ends exactly now', async () => {
    const { paymentGateway, useCase } = await createCheckoutUseCaseWithCustomer(
      {
        status: 'active',
        currentPeriodEnd: new Date('2026-02-01T00:00:00Z'),
      },
    );

    await expect(useCase.execute(defaultCheckoutInput)).resolves.toEqual({
      url: 'https://stripe/checkout',
    });
    expect(paymentGateway.checkoutInputs).toHaveLength(1);
  });

  it('requires a Clerk user id to create a missing Stripe customer', async () => {
    const { paymentGateway, useCase } = createCheckoutUseCase();

    await expect(
      useCase.execute({ ...trialCheckoutInput, clerkUserId: null }),
    ).rejects.toEqual(
      new ApplicationError('INTERNAL_ERROR', 'Clerk user id is required'),
    );
    expect(paymentGateway.customerInputs).toEqual([]);
    expect(paymentGateway.checkoutInputs).toEqual([]);
  });

  // The renewal terms are the disclosure the learner consents to; terms for
  // another plan would disclose the wrong price.
  it('refuses renewal terms for a plan other than the one selected', async () => {
    const { paymentGateway, useCase } = createCheckoutUseCase({
      renewalTerms: (_plan, trialEndsAt) =>
        getTestCheckoutTerms('annual', trialEndsAt),
    });

    await expect(useCase.execute(trialCheckoutInput)).rejects.toEqual(
      new ApplicationError(
        'INTERNAL_ERROR',
        'Checkout renewal terms do not match the selected plan',
      ),
    );
    expect(paymentGateway.customerInputs).toEqual([]);
    expect(paymentGateway.checkoutInputs).toEqual([]);
  });

  it('passes the request key to Checkout, and no request options without one', async () => {
    const { paymentGateway, useCase } = await createCheckoutUseCaseWithCustomer(
      {},
    );

    await useCase.execute({ ...trialCheckoutInput, idempotencyKey: 'req-1' });
    await useCase.execute(trialCheckoutInput);

    expect(paymentGateway.checkoutOptions).toStrictEqual([
      { idempotencyKey: 'req-1' },
      undefined,
    ]);
  });
});
