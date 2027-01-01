import { expect, test, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { DeferredPricingView } from '@/app/pricing/page';
import {
  createTestTrialCardCheck,
  createTestTrialOfferQuote,
} from '@/app/pricing/pricing-test-helpers';
import { FakeAuthGateway } from '@/src/application/test-helpers/fakes';
import { FakeUseCase } from '@/src/application/test-helpers/fakes/fake-use-cases';
import type {
  CheckEntitlementInput,
  CheckEntitlementOutput,
} from '@/src/application/use-cases/check-entitlement';
import { createUser } from '@/src/domain/test-helpers';

// The page module reaches server-only helpers, and everything it reads is
// injected here. No application module is replaced.
vi.mock('server-only', () => ({}));

/** The page for someone whose subscription has ended, so with no trial. */
function pricingFor(user: ReturnType<typeof createUser>) {
  return DeferredPricingView({
    searchParams: Promise.resolve({ reason: 'subscription_required' }),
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
