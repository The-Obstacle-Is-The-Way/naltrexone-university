import { CreateCheckoutSessionUseCase } from '@/src/application/use-cases/create-checkout-session';
import { quoteTrialEnd } from '@/src/domain/services';
import { createSubscription } from '@/src/domain/test-helpers';
import type { SubscriptionStatus } from '@/src/domain/value-objects';
import {
  FakeLogger,
  FakeOperationalAlerts,
  FakePaymentGateway,
  FakeStripeCustomerRepository,
  FakeSubscriptionRepository,
  FakeTrialOfferSigner,
} from './fakes';

export const defaultCheckoutInput = {
  userId: 'user-1',
  clerkUserId: 'clerk-1',
  email: 'user@example.com',
  plan: 'monthly' as const,
  successUrl:
    'https://app.example.com/checkout/success?session_id={CHECKOUT_SESSION_ID}',
  cancelUrl: 'https://app.example.com/pricing?checkout=cancel',
};

export const CHECKOUT_NOW = new Date('2026-02-01T00:00:00Z');
export const TRIAL_ENDS_AT = quoteTrialEnd(CHECKOUT_NOW);

export const getTestCheckoutTerms = (
  plan: 'monthly' | 'annual',
  trialEndsAt: Date | null,
) => ({
  plan,
  amountCents: plan === 'monthly' ? 2900 : 19900,
  currency: 'usd' as const,
  frequency: plan === 'monthly' ? ('month' as const) : ('year' as const),
  disclosureVersion: '2026-08-05',
  termsVersion: '2026-08-05',
  termsHash: 'terms-hash',
  disclosureSnapshot: trialEndsAt
    ? `Exact trial renewal disclosure until ${trialEndsAt.toISOString()}.`
    : 'Exact immediate renewal disclosure.',
  cancellationMethod: 'Billing page in the app or support@addictionboards.com',
});

// The trial offer the pricing page displayed, as its form posts it back.
export function displayedTrialOffer(
  plan: 'monthly' | 'annual' = 'monthly',
  trialEndsAt: Date = TRIAL_ENDS_AT,
  userId = 'user-1',
) {
  const terms = getTestCheckoutTerms(plan, trialEndsAt);
  return {
    shownTo: userId,
    hasTrial: true,
    disclosureVersion: terms.disclosureVersion,
    trialOffer: {
      trialEndsAt,
      signature: new FakeTrialOfferSigner().sign({
        ...terms,
        userId,
        trialEndsAt,
      }),
    },
  };
}

export const trialCheckoutInput = {
  ...defaultCheckoutInput,
  expectedOffer: displayedTrialOffer(),
};

export function createCheckoutPaymentGateway() {
  return new FakePaymentGateway({
    externalCustomerId: 'cus_new',
    checkoutUrl: 'https://stripe/checkout',
    portalUrl: 'https://stripe/portal',
    webhookResult: { eventId: 'evt_1', type: 'checkout.session.completed' },
  });
}

// A use case on 2026-02-01, over the given repositories and renewal terms.
export function createCheckoutUseCase(
  deps: {
    stripeCustomers?: FakeStripeCustomerRepository;
    subscriptions?: FakeSubscriptionRepository;
    renewalTerms?: typeof getTestCheckoutTerms;
    now?: () => Date;
  } = {},
) {
  const paymentGateway = createCheckoutPaymentGateway();
  const useCase = new CreateCheckoutSessionUseCase(
    deps.stripeCustomers ?? new FakeStripeCustomerRepository(),
    deps.subscriptions ?? new FakeSubscriptionRepository(),
    paymentGateway,
    new FakeLogger(),
    new FakeOperationalAlerts(),
    deps.now ?? (() => CHECKOUT_NOW),
    deps.renewalTerms ?? getTestCheckoutTerms,
    new FakeTrialOfferSigner(),
  );
  return { paymentGateway, useCase };
}

export async function createCheckoutUseCaseWithCustomer(input: {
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
