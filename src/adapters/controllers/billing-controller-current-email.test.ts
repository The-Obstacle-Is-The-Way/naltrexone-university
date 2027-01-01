// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { FakeRateLimiter } from '@/src/application/test-helpers/fakes';
import { createUser } from '@/src/domain/test-helpers';
import {
  createCheckoutSession,
  createTrialPaymentMethodSetupSession,
} from './billing-controller';
import { createBillingControllerDeps } from './test-helpers/billing-controller-deps';

// DEBT-503 item 1: pages read the stored email, but Stripe customer creation
// and card setup send it outside the app, so they ask Clerk for the current
// one. They ask only when they are about to create a session: a refused or
// replayed request spends none of Clerk's allowance.

const expectedOffer = {
  shownTo: crypto.randomUUID(),
  hasTrial: false,
  disclosureVersion: '2026-09-28.2',
} as const;

const displayedSetupTerms = {
  termsShownTo: crypto.randomUUID(),
  expectedPlan: 'monthly',
  expectedDisclosureVersion: '2026-12-24',
  expectedTrialEndsAt: new Date('2027-01-02T03:04:05.000Z'),
  renewalOptIn: true,
} as const;

function users() {
  const stored = createUser({ email: 'stored@example.com' });
  return { stored, fresh: { ...stored, email: 'fresh@example.com' } };
}

describe('billing reads the current email before Stripe', () => {
  it('sends checkout the email Clerk confirms', async () => {
    const { stored, fresh } = users();
    const deps = createBillingControllerDeps({
      user: stored,
      currentEmailUser: fresh,
    });

    await createCheckoutSession(
      { plan: 'monthly', expectedOffer, renewalOptIn: true },
      deps,
    );

    expect(deps.createCheckoutSessionUseCase.inputs).toMatchObject([
      { userId: stored.id, email: 'fresh@example.com' },
    ]);
  });

  it('sends card setup the email Clerk confirms', async () => {
    const { stored, fresh } = users();
    const deps = createBillingControllerDeps({
      user: stored,
      currentEmailUser: fresh,
    });

    await createTrialPaymentMethodSetupSession(displayedSetupTerms, deps);

    expect(
      deps.createTrialPaymentMethodSetupSessionUseCase.inputs,
    ).toMatchObject([{ userId: stored.id, email: 'fresh@example.com' }]);
  });

  it('requests no current-email refresh when checkout is rate limited', async () => {
    const deps = createBillingControllerDeps({
      rateLimiter: new FakeRateLimiter({
        success: false,
        limit: 10,
        remaining: 0,
        retryAfterSeconds: 60,
      }),
    });

    await createCheckoutSession(
      { plan: 'monthly', expectedOffer, renewalOptIn: true },
      deps,
    );

    expect(deps.authGateway.requireUserCalls).toEqual([{}]);
  });

  it('requests no current-email refresh for a replayed checkout', async () => {
    const deps = createBillingControllerDeps();
    const input = {
      plan: 'monthly',
      expectedOffer,
      renewalOptIn: true,
      idempotencyKey: '11111111-1111-1111-1111-111111111111',
    } as const;

    await createCheckoutSession(input, deps);
    await createCheckoutSession(input, deps);

    expect(deps.authGateway.requireUserCalls).toEqual([
      {},
      { currentEmail: true },
      {},
    ]);
  });

  it('requests no current-email refresh when card setup is rate limited', async () => {
    const deps = createBillingControllerDeps({
      rateLimiter: new FakeRateLimiter({
        success: false,
        limit: 10,
        remaining: 0,
        retryAfterSeconds: 60,
      }),
    });

    await createTrialPaymentMethodSetupSession(displayedSetupTerms, deps);

    expect(deps.authGateway.requireUserCalls).toEqual([{}]);
  });

  it('requests no current-email refresh for a replayed card setup', async () => {
    const deps = createBillingControllerDeps();
    const input = {
      ...displayedSetupTerms,
      idempotencyKey: '22222222-2222-2222-2222-222222222222',
    };

    await createTrialPaymentMethodSetupSession(input, deps);
    await createTrialPaymentMethodSetupSession(input, deps);

    expect(deps.authGateway.requireUserCalls).toEqual([
      {},
      { currentEmail: true },
      {},
    ]);
  });

  it('refuses when the refreshed account is a different user', async () => {
    const { stored } = users();
    const deps = createBillingControllerDeps({
      user: stored,
      currentEmailUser: createUser({ email: 'other@example.com' }),
    });

    const result = await createCheckoutSession(
      { plan: 'monthly', expectedOffer, renewalOptIn: true },
      deps,
    );

    expect(result).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect(deps.createCheckoutSessionUseCase.inputs).toEqual([]);
  });
});
