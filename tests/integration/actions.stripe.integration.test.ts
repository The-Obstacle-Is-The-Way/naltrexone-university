import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import * as schema from '@/db/schema';
import { ROUTES } from '@/lib/routes';
import {
  createCheckoutSession,
  createPortalSession,
} from '@/src/adapters/controllers/billing-controller';
import { createBillingControllerDeps } from '@/src/adapters/controllers/test-helpers/billing-controller-deps';
import { DrizzleIdempotencyKeyRepository } from '@/src/adapters/repositories/drizzle-idempotency-key-repository';
import { DrizzleStripeCustomerRepository } from '@/src/adapters/repositories/drizzle-stripe-customer-repository';
import { DrizzleSubscriptionRepository } from '@/src/adapters/repositories/drizzle-subscription-repository';
import {
  CHECKOUT_NOW,
  displayedTrialOffer,
  getTestCheckoutTerms,
  TRIAL_ENDS_AT,
} from '@/src/application/test-helpers/checkout-session-fixtures';
import {
  FakeAuthGateway,
  FakeCreateTrialPaymentMethodSetupSessionUseCase,
  FakeLogger,
  FakeOperationalAlerts,
  FakePaymentGateway,
  FakeRateLimiter,
  FakeSubscriptionRepository,
  FakeTrialOfferSigner,
} from '@/src/application/test-helpers/fakes';
import {
  CreateCheckoutSessionUseCase,
  CreatePortalSessionUseCase,
} from '@/src/application/use-cases';
import type { User } from '@/src/domain/entities';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error(
    'DATABASE_URL is required to run integration tests. Did you forget to set it?',
  );
}

const sql = postgres(databaseUrl, { max: 1 });
const db = drizzle(sql, { schema });

const cleanup = {
  userIds: [] as string[],
};

async function createUser(): Promise<User & { clerkUserId: string }> {
  const email = `it-${randomUUID()}@example.com`;
  const clerkUserId = `user_${randomUUID().replaceAll('-', '')}`;

  const [row] = await db
    .insert(schema.users)
    .values({ email, clerkUserId })
    .returning({
      id: schema.users.id,
      email: schema.users.email,
      createdAt: schema.users.createdAt,
      updatedAt: schema.users.updatedAt,
      clerkUserId: schema.users.clerkUserId,
    });

  if (!row) throw new Error('Failed to insert user');

  cleanup.userIds.push(row.id);
  return row;
}

afterEach(async () => {
  if (cleanup.userIds.length > 0) {
    await db
      .delete(schema.users)
      .where(inArray(schema.users.id, cleanup.userIds));
  }
  cleanup.userIds.length = 0;
});

afterAll(async () => {
  await sql.end({ timeout: 5 });
});

describe('billing controllers (integration)', () => {
  it('creates a checkout session and persists a stripe customer mapping', async () => {
    const user = await createUser();
    const paymentGateway = new FakePaymentGateway({
      externalCustomerId: 'cus_test_1',
      checkoutUrl: 'https://stripe.test/checkout',
      portalUrl: 'https://stripe.test/portal',
      webhookResult: { eventId: 'evt_1', type: 'checkout.session.completed' },
    });

    const stripeCustomerRepository = new DrizzleStripeCustomerRepository(db);
    const idempotencyKeyRepository = new DrizzleIdempotencyKeyRepository(
      db,
      () => CHECKOUT_NOW,
    );
    const createCheckoutSessionUseCase = new CreateCheckoutSessionUseCase(
      stripeCustomerRepository,
      new FakeSubscriptionRepository(),
      paymentGateway,
      new FakeLogger(),
      new FakeOperationalAlerts(),
      () => CHECKOUT_NOW,
      getTestCheckoutTerms,
      new FakeTrialOfferSigner(),
    );
    const createPortalSessionUseCase = new CreatePortalSessionUseCase(
      stripeCustomerRepository,
      new FakeSubscriptionRepository(),
      paymentGateway,
      () => CHECKOUT_NOW,
    );

    const result = await createCheckoutSession(
      {
        plan: 'monthly',
        expectedOffer: displayedTrialOffer('monthly', TRIAL_ENDS_AT, user.id),
        renewalOptIn: true,
      },
      {
        authGateway: new FakeAuthGateway(user),
        logger: new FakeLogger(),
        createCheckoutSessionUseCase,
        createPortalSessionUseCase,
        createTrialPaymentMethodSetupSessionUseCase:
          new FakeCreateTrialPaymentMethodSetupSessionUseCase({
            url: 'https://stripe.test/setup',
          }),
        idempotencyKeyRepository,
        rateLimiter: new FakeRateLimiter(),
        getClerkUserId: async () => user.clerkUserId,
        appUrl: 'http://localhost:3000',
        now: () => CHECKOUT_NOW,
      },
    );

    expect(result).toEqual({
      ok: true,
      data: { url: 'https://stripe.test/checkout' },
    });
    expect(paymentGateway.customerInputs).toHaveLength(1);
    expect(paymentGateway.checkoutInputs).toHaveLength(1);

    const mapping = await stripeCustomerRepository.findByUserId(user.id);
    expect(mapping).toEqual({ stripeCustomerId: 'cus_test_1' });

    expect(paymentGateway.checkoutInputs[0]).toMatchObject({
      userId: user.id,
      externalCustomerId: 'cus_test_1',
      plan: 'monthly',
      trialEndsAt: TRIAL_ENDS_AT,
    });
    expect(paymentGateway.checkoutInputs[0]?.cancelUrl).toContain(
      'checkout=cancel',
    );
    expect(paymentGateway.checkoutInputs[0]?.successUrl).toContain(
      ROUTES.CHECKOUT_SUCCESS,
    );
    expect(paymentGateway.checkoutInputs[0]?.successUrl).toContain(
      'session_id=',
    );
  });

  it('resolves only the signed-in subscriber from Postgres and refuses a repeat after cancellation is scheduled', async () => {
    const user = await createUser();
    const other = await createUser();
    const now = () => CHECKOUT_NOW;
    const customers = new DrizzleStripeCustomerRepository(db);
    const subscriptions = new DrizzleSubscriptionRepository(
      db,
      { monthly: 'price_monthly', annual: 'price_annual' },
      now,
    );
    const current = {
      externalCustomerId: `cus_${randomUUID()}`,
      externalSubscriptionId: `sub_${randomUUID()}`,
      userId: user.id,
      plan: 'monthly',
      status: 'inTrial',
      currentPeriodEnd: TRIAL_ENDS_AT,
      cancelAtPeriodEnd: false,
      startedAt: CHECKOUT_NOW,
      billingCycleAnchor: TRIAL_ENDS_AT,
    } as const;
    for (const observation of [
      {
        ...current,
        userId: other.id,
        externalSubscriptionId: `sub_${randomUUID()}`,
        externalCustomerId: `cus_${randomUUID()}`,
      },
      current,
    ]) {
      await customers.insert(
        observation.userId,
        observation.externalCustomerId,
      );
      await expect(
        subscriptions.upsert({ ...observation, expectedVersion: null }),
      ).resolves.toEqual({ persisted: true });
    }
    const payments = new FakePaymentGateway({
      externalCustomerId: current.externalCustomerId,
      checkoutUrl: 'https://stripe.test/checkout',
      portalUrl: 'https://stripe.test/review',
      subscription: current,
      webhookResult: {
        eventId: 'evt_portal',
        type: 'customer.subscription.updated',
      },
    });
    const deps = {
      ...createBillingControllerDeps({ user, now }),
      idempotencyKeyRepository: new DrizzleIdempotencyKeyRepository(db, now),
      createPortalSessionUseCase: new CreatePortalSessionUseCase(
        customers,
        subscriptions,
        payments,
        now,
      ),
    };
    const input = { intent: 'cancel' as const, idempotencyKey: randomUUID() };
    await expect(createPortalSession(input, deps)).resolves.toEqual({
      ok: true,
      data: { url: 'https://stripe.test/review' },
    });
    expect(payments.portalInputs).toStrictEqual([
      {
        externalCustomerId: current.externalCustomerId,
        cancelSubscriptionId: current.externalSubscriptionId,
        returnUrl: 'https://app.example.com/app/billing',
        profile: 'trial',
      },
    ]);
    await expect(
      subscriptions.upsert({
        ...current,
        cancelAtPeriodEnd: true,
        expectedVersion: 1,
      }),
    ).resolves.toEqual({ persisted: true });
    await expect(createPortalSession(input, deps)).resolves.toMatchObject({
      ok: false,
      error: { code: 'CONFLICT' },
    });
    expect(payments.portalInputs).toHaveLength(1);
  });

  it('creates a portal session for an existing stripe customer mapping', async () => {
    const user = await createUser();
    const paymentGateway = new FakePaymentGateway({
      externalCustomerId: 'cus_test_2',
      checkoutUrl: 'https://stripe.test/checkout2',
      portalUrl: 'https://stripe.test/portal2',
      webhookResult: { eventId: 'evt_2', type: 'checkout.session.completed' },
    });

    const stripeCustomerRepository = new DrizzleStripeCustomerRepository(db);
    const idempotencyKeyRepository = new DrizzleIdempotencyKeyRepository(
      db,
      () => CHECKOUT_NOW,
    );
    const createCheckoutSessionUseCase = new CreateCheckoutSessionUseCase(
      stripeCustomerRepository,
      new FakeSubscriptionRepository(),
      paymentGateway,
      new FakeLogger(),
      new FakeOperationalAlerts(),
      () => CHECKOUT_NOW,
      getTestCheckoutTerms,
      new FakeTrialOfferSigner(),
    );
    const createPortalSessionUseCase = new CreatePortalSessionUseCase(
      stripeCustomerRepository,
      new FakeSubscriptionRepository(),
      paymentGateway,
      () => CHECKOUT_NOW,
    );

    await createCheckoutSession(
      {
        plan: 'annual',
        expectedOffer: displayedTrialOffer('annual', TRIAL_ENDS_AT, user.id),
        renewalOptIn: true,
      },
      {
        authGateway: new FakeAuthGateway(user),
        logger: new FakeLogger(),
        createCheckoutSessionUseCase,
        createPortalSessionUseCase,
        createTrialPaymentMethodSetupSessionUseCase:
          new FakeCreateTrialPaymentMethodSetupSessionUseCase({
            url: 'https://stripe.test/setup',
          }),
        idempotencyKeyRepository,
        rateLimiter: new FakeRateLimiter(),
        getClerkUserId: async () => user.clerkUserId,
        appUrl: 'http://localhost:3000',
        now: () => CHECKOUT_NOW,
      },
    );

    const result = await createPortalSession(
      {},
      {
        authGateway: new FakeAuthGateway(user),
        logger: new FakeLogger(),
        createCheckoutSessionUseCase,
        createPortalSessionUseCase,
        createTrialPaymentMethodSetupSessionUseCase:
          new FakeCreateTrialPaymentMethodSetupSessionUseCase({
            url: 'https://stripe.test/setup',
          }),
        idempotencyKeyRepository,
        rateLimiter: new FakeRateLimiter(),
        getClerkUserId: async () => user.clerkUserId,
        appUrl: 'http://localhost:3000',
        now: () => CHECKOUT_NOW,
      },
    );

    expect(result).toEqual({
      ok: true,
      data: { url: 'https://stripe.test/portal2' },
    });
    expect(paymentGateway.portalInputs).toHaveLength(1);
    // No subscription is recorded, so the portal fails closed to the trial
    // profile (DEBT-414 F05).
    expect(paymentGateway.portalInputs[0]).toMatchObject({
      externalCustomerId: 'cus_test_2',
      profile: 'trial',
    });
    expect(paymentGateway.portalInputs[0]?.returnUrl).toBe(
      'http://localhost:3000/app/billing',
    );
  });
});
