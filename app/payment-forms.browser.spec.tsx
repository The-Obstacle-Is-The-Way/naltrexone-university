import type { ComponentProps } from 'react';
import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { BillingContent } from '@/app/(app)/app/billing/billing-content';
import { renderAppLayout } from '@/app/(app)/app/layout';
import {
  createInMemoryServer,
  PROVIDER_IDS,
  PROVIDER_PAGES,
} from '@/app/(app)/app/shared/in-memory-server-test-helpers';
import { executeCreateTrialPaymentMethodAction } from '@/app/(app)/app/trial-payment-method-action-handler';
import { PricingView } from '@/app/pricing/pricing-view';
import { subscribeToPlan } from '@/app/pricing/subscribe-to-plan';
import { quotePlanTrialOffers } from '@/app/pricing/trial-offers';
import {
  APP_MANAGE_BILLING_REDIRECTS,
  PRICING_MANAGE_BILLING_REDIRECTS,
  submitCancelSubscription,
  submitManageBilling,
} from '@/lib/manage-billing/submit-manage-billing';
import * as billing from '@/src/adapters/controllers/billing-controller';
import { createTestTrialCheckoutConsent } from '@/src/application/test-helpers/trial-checkout-consent';
import { DAY_MS } from '@/src/domain/services/time-constants';
import { createSubscription, createUser } from '@/src/domain/test-helpers';
import {
  createRedirect,
  untilRedirect,
} from '@/tests/test-helpers/create-redirect';

vi.mock('server-only', () => ({}));

const user = createUser({ id: crypto.randomUUID() });
const active = createSubscription({ userId: user.id });
const inTrial = createSubscription({
  userId: user.id,
  status: 'inTrial',
  currentPeriodEnd: new Date(Date.now() + 5 * DAY_MS),
});
const ended = createSubscription({
  userId: user.id,
  status: 'canceled',
  currentPeriodEnd: new Date(Date.now() - DAY_MS),
});

/**
 * Each form's action with the server's own code behind it: what the form holds
 * goes all the way to the payment provider. The provider, the database and the
 * sign-in are stand-ins.
 */
function connectForms(subscription: typeof active | null) {
  const server = createInMemoryServer({ user, subscription });
  const deps = server.controllers.createBillingControllerDeps();
  const { openedPages, redirectFn } = createRedirect();
  const forms = {
    redirectFn,
    reportRefusal: async (refused: unknown) => {
      throw new Error(`The form is incomplete: ${JSON.stringify(refused)}`);
    },
    createCheckoutSessionFn: (
      input: Parameters<typeof billing.createCheckoutSession>[0],
    ) =>
      server.answer('createCheckoutSession', () =>
        billing.createCheckoutSession(input, deps),
      ),
    createSessionFn: (
      input: Parameters<typeof billing.createTrialPaymentMethodSetupSession>[0],
    ) =>
      server.answer('createTrialPaymentMethodSetupSession', () =>
        billing.createTrialPaymentMethodSetupSession(input, deps),
      ),
    createPortalSessionFn: (
      input: Parameters<typeof billing.createPortalSession>[0],
    ) =>
      server.answer('createPortalSession', () =>
        billing.createPortalSession(input, deps),
      ),
  };
  return { server, forms, openedPages };
}

function pricingPage(
  forms: ReturnType<typeof connectForms>['forms'],
  props: Partial<ComponentProps<typeof PricingView>>,
) {
  return (
    <PricingView
      isEntitled={false}
      banner={null}
      subscribeMonthlyAction={(form) =>
        untilRedirect(subscribeToPlan('monthly', form, forms))
      }
      subscribeAnnualAction={(form) =>
        untilRedirect(subscribeToPlan('annual', form, forms))
      }
      {...props}
    />
  );
}

it.each(['monthly', 'annual'] as const)(
  'starts the %s trial that Pricing showed',
  {
    meta: {
      ruleProof: {
        file: 'app/payment-forms.browser.spec.tsx',
        title: 'starts the %s trial that Pricing showed',
      },
    },
  },
  async (plan) => {
    const { server, forms, openedPages } = connectForms(null);
    const trialOffers = quotePlanTrialOffers(
      server.useCases.createQuoteTrialOfferUseCase(),
      user.id,
    );
    const screen = await render(
      pricingPage(forms, { trialOffers, selectedPlan: plan }),
    );

    await screen.getByRole('checkbox').click();
    await screen.getByRole('button', { name: 'Start free trial' }).click();

    await expect.poll(() => openedPages).toEqual([PROVIDER_PAGES.checkoutUrl]);
    expect(server.payments.checkoutInputs).toMatchObject([
      { plan, trialEndsAt: new Date(trialOffers[plan].trialEndsAt) },
    ]);
  },
);

it('sells the plan to a learner who has had a trial', async () => {
  const { server, forms, openedPages } = connectForms(ended);
  const screen = await render(pricingPage(forms, { selectedPlan: 'annual' }));

  await screen.getByRole('checkbox').click();
  await screen.getByRole('button', { name: 'Subscribe', exact: true }).click();

  await expect.poll(() => openedPages).toEqual([PROVIDER_PAGES.checkoutUrl]);
  expect(server.payments.checkoutInputs).toMatchObject([{ plan: 'annual' }]);
  expect(server.payments.checkoutInputs[0]).not.toHaveProperty('trialEndsAt');
});

it('shows the plan again when its trial offer is too old', async () => {
  const { server, forms, openedPages } = connectForms(null);
  const twoDaysAgo = new Date(Date.now() - 2 * DAY_MS);
  const trialOffers = quotePlanTrialOffers(
    createInMemoryServer({
      user,
      now: () => twoDaysAgo,
    }).useCases.createQuoteTrialOfferUseCase(),
    user.id,
  );
  const screen = await render(
    pricingPage(forms, { trialOffers, selectedPlan: 'annual' }),
  );

  await screen.getByRole('checkbox').click();
  await screen.getByRole('button', { name: 'Start free trial' }).click();

  await expect
    .poll(() => openedPages)
    .toEqual(['/pricing?checkout=offer_changed&plan=annual']);
  expect(server.takeRefusals()).toEqual([
    { request: 'createCheckoutSession', code: 'VALIDATION_ERROR' },
  ]);
});

it('adds a card to the trial that the banner names', async () => {
  const { server, forms, openedPages } = connectForms(inTrial);
  await server.consents.save(
    createTestTrialCheckoutConsent({
      ...PROVIDER_IDS,
      userId: user.id,
      plan: inTrial.plan,
      trialEndsAt: inTrial.currentPeriodEnd,
    }),
  );
  const screen = await render(
    await renderAppLayout({
      children: null,
      enforceEntitledAppUserFn: async () => ({
        userId: user.id,
        subscriptionStatus: 'inTrial',
        plan: inTrial.plan,
        trialEndsAt: inTrial.currentPeriodEnd,
        trialEnding: 'needsCard',
      }),
      authNavFn: async () => null,
      mobileNav: null,
      createTrialPaymentMethodActionFn: (form) =>
        untilRedirect(executeCreateTrialPaymentMethodAction(form, forms)),
    }),
  );

  await screen
    .getByRole('button', { name: 'Add a card to keep access' })
    .click();
  await screen.getByRole('checkbox').click();
  await screen.getByRole('button', { name: 'Add a card', exact: true }).click();

  await expect.poll(() => openedPages).toEqual([PROVIDER_PAGES.trialSetupUrl]);
  expect(server.payments.trialSetupInputs).toMatchObject([
    { trialEndsAt: inTrial.currentPeriodEnd },
  ]);
});

it.each([
  {
    button: 'Manage in Stripe',
    asked: [{ cancelSubscriptionId: undefined }],
    page: (forms: ReturnType<typeof connectForms>['forms']) => (
      <BillingContent
        subscription={active}
        manageBillingAction={(form) =>
          untilRedirect(
            submitManageBilling(form, APP_MANAGE_BILLING_REDIRECTS, forms),
          )
        }
      />
    ),
  },
  {
    button: 'Cancel subscription',
    asked: [{ cancelSubscriptionId: PROVIDER_IDS.externalSubscriptionId }],
    page: (forms: ReturnType<typeof connectForms>['forms']) => (
      <BillingContent
        subscription={active}
        manageBillingAction={async () => {}}
        cancelSubscriptionAction={() =>
          untilRedirect(submitCancelSubscription(forms))
        }
      />
    ),
  },
  {
    button: 'Manage billing',
    asked: [{ cancelSubscriptionId: undefined }],
    page: (forms: ReturnType<typeof connectForms>['forms']) =>
      pricingPage(forms, {
        manageBillingAction: (form) =>
          untilRedirect(
            submitManageBilling(form, PRICING_MANAGE_BILLING_REDIRECTS, forms),
          ),
      }),
  },
])('opens the billing pages with $button', async ({ button, page, asked }) => {
  const { server, forms, openedPages } = connectForms(active);
  const screen = await render(page(forms));

  await screen.getByRole('button', { name: button }).click();

  await expect.poll(() => openedPages).toEqual([PROVIDER_PAGES.portalUrl]);
  expect(
    server.payments.portalInputs.map(({ cancelSubscriptionId }) => ({
      cancelSubscriptionId,
    })),
  ).toEqual(asked);
});
