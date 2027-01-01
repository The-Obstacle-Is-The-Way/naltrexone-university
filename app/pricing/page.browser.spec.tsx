import { expect, test, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { DeferredPricingView } from '@/app/pricing/page';
import {
  createTestTrialCardCheck,
  createTestTrialOfferQuote,
} from '@/app/pricing/pricing-test-helpers';
import * as subscribeActions from '@/app/pricing/subscribe-actions';
import { subscribeToPlan } from '@/app/pricing/subscribe-to-plan';
import { createCheckoutRenewalTerms } from '@/lib/pricing-data';
import { toPricingRoute } from '@/lib/routes';
import { createCheckoutSession } from '@/src/adapters/controllers/billing-controller';
import { createBillingControllerDeps } from '@/src/adapters/controllers/test-helpers/billing-controller-deps';
import {
  CHECKOUT_NOW,
  createCheckoutUseCase,
} from '@/src/application/test-helpers/checkout-session-fixtures';
import {
  FakeAuthGateway,
  FakeSubscriptionRepository,
} from '@/src/application/test-helpers/fakes';
import { FakeUseCase } from '@/src/application/test-helpers/fakes/fake-use-cases';
import type {
  CheckEntitlementInput,
  CheckEntitlementOutput,
} from '@/src/application/use-cases/check-entitlement';
import type { User } from '@/src/domain/entities';
import { createSubscription, createUser } from '@/src/domain/test-helpers';

// The page module reaches server-only helpers, and everything it reads is
// injected here.
vi.mock('server-only', () => ({}));
vi.mock('@/app/pricing/subscribe-actions', { spy: true });

type SearchParams = Awaited<
  Parameters<typeof DeferredPricingView>[0]['searchParams']
>;

/** The page for someone whose subscription has ended, so with no trial. */
function pricingFor(
  user: User,
  searchParams: SearchParams = { reason: 'subscription_required' },
) {
  return DeferredPricingView({
    searchParams: Promise.resolve(searchParams),
    deps: {
      authGateway: new FakeAuthGateway(user),
      checkEntitlementUseCase: new FakeUseCase<
        CheckEntitlementInput,
        CheckEntitlementOutput
      >({
        isEntitled: false,
        reason: 'subscription_required',
        subscriptionStatus: 'canceled',
      }),
      quoteTrialOfferUseCase: createTestTrialOfferQuote(),
      checkTrialCardSetupUseCase: createTestTrialCardCheck(),
    },
  });
}

/**
 * Sends the page's forms through the real action, controller and use case, as
 * the person who is signed in by then. Returns where each form led.
 */
function signIn(user: User): string[] {
  const { useCase } = createCheckoutUseCase({
    subscriptions: new FakeSubscriptionRepository([
      createSubscription({
        userId: user.id,
        status: 'canceled',
        currentPeriodEnd: new Date(CHECKOUT_NOW.getTime() - 1),
      }),
    ]),
    renewalTerms: createCheckoutRenewalTerms,
  });
  const deps = {
    ...createBillingControllerDeps({ user }),
    createCheckoutSessionUseCase: useCase,
  };
  const destinations: string[] = [];
  vi.mocked(subscribeActions.subscribeMonthlyAction).mockImplementation(
    async (formData) => {
      const left = new Error('The page is left');
      await subscribeToPlan('monthly', formData, {
        createCheckoutSessionFn: (input) => createCheckoutSession(input, deps),
        redirectFn: (url) => {
          destinations.push(url);
          throw left;
        },
      }).catch((error: unknown) => {
        if (error !== left) throw error;
      });
    },
  );
  return destinations;
}

// Next.js keeps the pages a person left, and what they hold, when they sign
// out and someone else signs in from the same tab (BUG-411).
test('keeps the terms a person accepted for them alone', async () => {
  const person = createUser();
  const screen = await render(await pricingFor(person));
  const subscribe = screen.getByRole('button', { name: 'Subscribe monthly' });
  await subscribe.click();
  const optIn = screen.getByRole('dialog').getByRole('checkbox');
  await optIn.click();
  await expect.element(optIn).toBeChecked();

  await screen.rerender(await pricingFor(person));
  await expect.element(optIn).toBeChecked();

  await screen.rerender(await pricingFor(createUser()));
  await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
  await subscribe.click();
  await expect.element(optIn).not.toBeChecked();
});

// A tab that slept still shows the last person's page.
test('sells nothing on terms that someone else accepted, and asks again', async () => {
  const screen = await render(await pricingFor(createUser()));
  await screen.getByRole('button', { name: 'Subscribe monthly' }).click();
  const dialog = screen.getByRole('dialog');
  const optIn = dialog.getByRole('checkbox');
  const submit = dialog.getByRole('button', { name: 'Subscribe', exact: true });
  await optIn.click();

  const buyer = createUser();
  const destinations = signIn(buyer);
  await submit.click();
  await expect
    .poll(() => destinations)
    .toEqual([toPricingRoute({ checkout: 'offer_changed', plan: 'monthly' })]);

  await screen.rerender(
    await pricingFor(buyer, { checkout: 'offer_changed', plan: 'monthly' }),
  );
  await expect
    .element(dialog.getByText(/nothing was started\. Review the current terms/))
    .toBeVisible();
  await expect.element(optIn).not.toBeChecked();

  await optIn.click();
  await submit.click();
  await expect.poll(() => destinations[1]).toBe('https://stripe/checkout');
});
