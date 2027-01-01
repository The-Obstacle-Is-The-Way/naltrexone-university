import { describe, expect, it } from 'vitest';
import { createSubscription } from '@/src/domain/test-helpers';
import {
  CHECKOUT_NOW,
  createCheckoutPaymentGateway,
  createCheckoutUseCase,
  createCheckoutUseCaseWithCustomer,
  defaultCheckoutInput,
  displayedTrialOffer,
  getTestCheckoutTerms,
  TRIAL_ENDS_AT,
  trialCheckoutInput,
} from '../test-helpers/checkout-session-fixtures';
import {
  FakeLogger,
  FakeOperationalAlerts,
  FakeStripeCustomerRepository,
  FakeSubscriptionRepository,
  FakeTrialOfferSigner,
} from '../test-helpers/fakes';
import { CreateCheckoutSessionUseCase } from './create-checkout-session';

describe('CreateCheckoutSessionUseCase displayed offers', () => {
  const offerChanged = {
    code: 'VALIDATION_ERROR',
    message:
      'The displayed subscription offer has changed. Review the current terms before continuing.',
    details: { reason: 'subscription_offer_changed' },
  };
  const standardOffer = {
    shownTo: 'user-1',
    hasTrial: false,
    disclosureVersion: '2026-08-05',
  };
  const canceled = [
    createSubscription({
      userId: 'user-1',
      status: 'canceled' as const,
      currentPeriodEnd: new Date('2026-01-01T00:00:00Z'),
    }),
  ];

  it.each([
    [
      'a paid offer of an older version',
      canceled,
      { ...standardOffer, disclosureVersion: '2026-01-01' },
    ],
    // BUG-411: someone who used the browser before, and ticked its opt-in.
    [
      'a paid offer shown to someone else',
      canceled,
      { ...standardOffer, shownTo: 'user-2' },
    ],
    [
      'a trial shown before a subscription existed',
      canceled,
      displayedTrialOffer(),
    ],
    ['a paid offer when a trial is due', [], standardOffer],
    [
      'a trial offer of an older version',
      [],
      { ...displayedTrialOffer(), disclosureVersion: '2026-01-01' },
    ],
    [
      'a trial offer from before offers had dates',
      [],
      { ...standardOffer, hasTrial: true },
    ],
    ['no offer at all when a trial is due', [], undefined],
    ['the other plan’s trial offer', [], displayedTrialOffer('annual')],
    [
      'a trial offer signed for another buyer',
      [],
      {
        ...displayedTrialOffer('monthly', TRIAL_ENDS_AT, 'user-2'),
        shownTo: 'user-1',
      },
    ],
    [
      'a trial end the server never displayed',
      [],
      {
        ...displayedTrialOffer(),
        trialOffer: {
          ...displayedTrialOffer().trialOffer,
          trialEndsAt: new Date('2027-02-09T01:01:00.000Z'),
        },
      },
    ],
  ])(
    'refuses %s before any provider effect',
    {
      meta: {
        ruleProof: {
          file: 'src/application/use-cases/create-checkout-session-offers.test.ts',
          title: 'refuses %s before any provider effect',
        },
      },
    },
    async (_label, rows, expectedOffer) => {
      const { paymentGateway, useCase } = createCheckoutUseCase({
        subscriptions: new FakeSubscriptionRepository([...rows]),
      });

      await expect(
        useCase.execute({
          ...defaultCheckoutInput,
          ...(expectedOffer ? { expectedOffer } : {}),
        }),
      ).rejects.toMatchObject(offerChanged);
      expect(paymentGateway.customerInputs).toEqual([]);
      expect(paymentGateway.checkoutInputs).toEqual([]);
    },
  );

  // DEBT-414 F19b: a page left open too long would sell a trial shorter than
  // the seven full days it promises.
  it('accepts a displayed trial offer until its last moment and not after', async () => {
    const lastMoment = new Date('2026-02-01T00:51:00.000Z');
    const atLastMoment = createCheckoutUseCase({ now: () => lastMoment });
    const tooLate = createCheckoutUseCase({
      now: () => new Date(lastMoment.getTime() + 1),
    });

    await expect(
      atLastMoment.useCase.execute(trialCheckoutInput),
    ).resolves.toEqual({ url: 'https://stripe/checkout' });
    await expect(
      tooLate.useCase.execute(trialCheckoutInput),
    ).rejects.toMatchObject(offerChanged);
    expect(tooLate.paymentGateway.customerInputs).toEqual([]);
    expect(tooLate.paymentGateway.checkoutInputs).toEqual([]);
  });

  it.each([true, false])(
    'creates Checkout when the displayed trial=%s offer still matches',
    async (hasTrial) => {
      const { useCase, paymentGateway } =
        await createCheckoutUseCaseWithCustomer(
          hasTrial
            ? {}
            : {
                status: 'canceled',
                currentPeriodEnd: new Date('2026-01-01T00:00:00Z'),
              },
        );
      await expect(
        useCase.execute({
          ...defaultCheckoutInput,
          expectedOffer: hasTrial ? displayedTrialOffer() : standardOffer,
        }),
      ).resolves.toEqual({ url: 'https://stripe/checkout' });
      expect(paymentGateway.checkoutInputs[0]).toMatchObject(
        getTestCheckoutTerms('monthly', hasTrial ? TRIAL_ENDS_AT : null),
      );
    },
  );

  it('passes the displayed trial end to the gateway for a first-time user', async () => {
    const paymentGateway = createCheckoutPaymentGateway();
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

    await expect(useCase.execute(trialCheckoutInput)).resolves.toEqual({
      url: 'https://stripe/checkout',
    });

    expect(paymentGateway.checkoutInputs).toEqual([
      {
        userId: 'user-1',
        externalCustomerId: 'cus_existing',
        ...getTestCheckoutTerms('monthly', TRIAL_ENDS_AT),
        successUrl:
          'https://app.example.com/checkout/success?session_id={CHECKOUT_SESSION_ID}',
        cancelUrl: 'https://app.example.com/pricing?checkout=cancel',
        trialEndsAt: TRIAL_ENDS_AT,
      },
    ]);
  });

  it('does not pass a trial to the gateway for a user with an existing subscription row', async () => {
    const paymentGateway = createCheckoutPaymentGateway();
    const stripeCustomers = new FakeStripeCustomerRepository();
    await stripeCustomers.insert('user-1', 'cus_existing');
    const subscriptions = new FakeSubscriptionRepository([
      createSubscription({
        userId: 'user-1',
        status: 'canceled',
        currentPeriodEnd: new Date('2026-01-01T00:00:00Z'),
      }),
    ]);

    const useCase = new CreateCheckoutSessionUseCase(
      stripeCustomers,
      subscriptions,
      paymentGateway,
      new FakeLogger(),
      new FakeOperationalAlerts(),
      () => CHECKOUT_NOW,
      getTestCheckoutTerms,
      new FakeTrialOfferSigner(),
    );

    await expect(useCase.execute(defaultCheckoutInput)).resolves.toEqual({
      url: 'https://stripe/checkout',
    });

    expect(paymentGateway.checkoutInputs).toHaveLength(1);
    expect(paymentGateway.checkoutInputs[0]).not.toHaveProperty('trialEndsAt');
  });
});
