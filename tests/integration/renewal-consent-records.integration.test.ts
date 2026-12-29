import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { PostgresJsPreparedQuery } from 'drizzle-orm/postgres-js/session';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import {
  renewalConsentRecords,
  renewalNoticeDeliveries,
  stripeSubscriptions,
  users,
} from '@/db/schema';
import { FakeStripeCheckoutClient } from '@/src/adapters/gateways/stripe/test-helpers/fake-stripe-checkout-client';
import {
  checkCheckoutConsent,
  countCheckoutConsentGaps,
} from '@/src/adapters/jobs/checkout-consent-watch';
import { reconcileStripeSubscriptions } from '@/src/adapters/jobs/reconcile-stripe-subscriptions';
import { DrizzleRenewalConsentRecordRepository } from '@/src/adapters/repositories/drizzle-renewal-consent-record-repository';
import { DrizzleStripeCustomerRepository } from '@/src/adapters/repositories/drizzle-stripe-customer-repository';
import { DrizzleSubscriptionRepository } from '@/src/adapters/repositories/drizzle-subscription-repository';
import {
  FakeLogger,
  FakeOperationalAlerts,
} from '@/src/application/test-helpers/fakes';
import { newRenewalConsentRecord } from '@/src/domain/entities';
import {
  runRenewalConsentTerminationContract,
  terminationConsentInput,
} from '@/tests/shared/renewal-consent-termination-contract';
import { runTrialCheckoutConsentContract } from '@/tests/shared/trial-checkout-consent-contract';
import {
  cleanupAfterEach,
  closeConnection,
  createCleanupState,
  createIntegrationDb,
  createUser,
} from './helpers';

const primary = createIntegrationDb();
const competing = createIntegrationDb();
const { db } = primary;
const cleanup = createCleanupState();
const consentIds: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  if (consentIds.length > 0) {
    await db
      .delete(renewalConsentRecords)
      .where(inArray(renewalConsentRecords.id, consentIds));
  }
  consentIds.length = 0;
  await cleanupAfterEach(db, cleanup);
});

afterAll(async () => {
  await Promise.all([
    closeConnection(primary.sql),
    closeConnection(competing.sql),
  ]);
});

function consentInput(
  userId: string,
  sourceId = `cs_${randomUUID()}`,
  acceptedAt = new Date('2026-08-06T12:00:00Z'),
) {
  return newRenewalConsentRecord({
    userId,
    consumerReference: 'a'.repeat(64),
    externalCustomerId: 'cus_renewal_123',
    externalSubscriptionId: 'sub_renewal_123',
    checkoutSessionId: sourceId,
    setupSessionId: null,
    applicationSourceId: null,
    plan: 'monthly',
    amountCents: 2900,
    currency: 'usd',
    frequency: 'month',
    trialEndsAt: null,
    cancellationDeadline: new Date('2026-09-06T12:00:00Z'),
    cancellationMethod:
      'Billing page in the app or support@addictionboards.com',
    disclosureSnapshot: 'Exact immediate renewal disclosure.',
    disclosureVersion: '2026-08-05',
    termsVersion: '2026-08-05',
    termsHash: 'terms-hash',
    consentSource: 'stripe_checkout',
    acceptedAt,
    consentKind: 'initial_offer',
    priorAmountCents: null,
    proposedAmountCents: null,
    effectiveRenewalAt: null,
  });
}

describe('renewal consent record persistence', () => {
  it('persists one exact snapshot under concurrent same-source deliveries', async () => {
    const user = await createUser(db, cleanup);
    const repository = new DrizzleRenewalConsentRecordRepository(primary.db);
    const competingRepository = new DrizzleRenewalConsentRecordRepository(
      competing.db,
    );
    const input = consentInput(user.id);

    const [first, replay] = await Promise.all([
      repository.save(input),
      competingRepository.save(input),
    ]);
    consentIds.push(first.id);

    expect(replay).toEqual(first);
    expect(first).toMatchObject({
      ...input,
      userId: user.id,
      disclosureSnapshot: 'Exact immediate renewal disclosure.',
      cancellationMethod:
        'Billing page in the app or support@addictionboards.com',
    });
  });

  it('rejects a cross-user replay of the same Stripe Checkout Session', async () => {
    const firstUser = await createUser(db, cleanup);
    const secondUser = await createUser(db, cleanup);
    const repository = new DrizzleRenewalConsentRecordRepository(db);
    const input = consentInput(firstUser.id);
    const saved = await repository.save(input);
    consentIds.push(saved.id);

    await expect(
      repository.save({ ...input, userId: secondUser.id }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('persists and finds application consent by its explicit source identity', async () => {
    const user = await createUser(db, cleanup);
    const repository = new DrizzleRenewalConsentRecordRepository(db);
    const input = {
      ...consentInput(user.id),
      checkoutSessionId: null,
      applicationSourceId: `application-consent:${randomUUID()}`,
      consentSource: 'application' as const,
      consentKind: 'price_increase' as const,
      priorAmountCents: 2900,
      proposedAmountCents: 3900,
      effectiveRenewalAt: new Date('2027-01-01T00:00:00Z'),
    };

    const saved = await repository.save(input);
    consentIds.push(saved.id);

    await expect(
      repository.findBySource({
        applicationSourceId: input.applicationSourceId,
      }),
    ).resolves.toEqual(saved);
  });

  it('survives account deletion with its local user reference cleared', async () => {
    const user = await createUser(db, cleanup);
    const repository = new DrizzleRenewalConsentRecordRepository(db);
    const saved = await repository.save(consentInput(user.id));
    consentIds.push(saved.id);

    await db.delete(users).where(inArray(users.id, [user.id]));

    await expect(repository.findById(saved.id)).resolves.toMatchObject({
      userId: null,
      consumerReference: 'a'.repeat(64),
    });
  });

  it('prunes only terminated records whose legal retention date is due', async () => {
    const user = await createUser(db, cleanup);
    const repository = new DrizzleRenewalConsentRecordRepository(db);
    const activeInput = {
      ...consentInput(user.id),
      acceptedAt: new Date('2020-01-01T00:00:00Z'),
      retainUntil: new Date('2023-01-01T00:00:00Z'),
    };
    const active = await repository.save(activeInput);
    const terminated = await repository.save({
      ...activeInput,
      checkoutSessionId: `cs_${randomUUID()}`,
      externalSubscriptionId: 'sub_renewal_terminated',
    });
    consentIds.push(active.id, terminated.id);
    const [acknowledgment] = await db
      .insert(renewalNoticeDeliveries)
      .values({
        noticeKind: 'acknowledgment',
        consentRecordId: terminated.id,
        disclosureVersion: terminated.disclosureVersion,
        destination: 'subscriber@example.com',
        providerIdempotencyKey: `renewal-notice/${randomUUID()}`,
        payloadSnapshot: 'Immutable acknowledgment.',
        payloadHash: 'b'.repeat(64),
      })
      .returning({ id: renewalNoticeDeliveries.id });
    if (!acknowledgment) {
      throw new Error('Acknowledgment fixture was not inserted');
    }
    await repository.markSubscriptionTerminated({
      externalSubscriptionId: terminated.externalSubscriptionId,
      terminatedAt: new Date('2021-01-01T00:00:00Z'),
    });

    await expect(
      repository.pruneExpired({
        before: new Date('2024-01-01T00:00:00Z'),
        limit: 1,
      }),
    ).resolves.toBe(1);
    await expect(repository.findById(active.id)).resolves.not.toBeNull();
    await expect(
      db.query.renewalNoticeDeliveries.findFirst({
        where: eq(renewalNoticeDeliveries.id, acknowledgment.id),
      }),
    ).resolves.toBeUndefined();
  });

  it('does not shorten retention for an out-of-order termination replay', async () => {
    const user = await createUser(db, cleanup);
    const repository = new DrizzleRenewalConsentRecordRepository(db);
    const saved = await repository.save(consentInput(user.id));
    consentIds.push(saved.id);
    await repository.markSubscriptionTerminated({
      externalSubscriptionId: saved.externalSubscriptionId,
      terminatedAt: new Date('2030-02-01T00:00:00Z'),
    });

    await repository.markSubscriptionTerminated({
      externalSubscriptionId: saved.externalSubscriptionId,
      terminatedAt: new Date('2027-01-01T00:00:00Z'),
    });

    await repository.markSubscriptionTerminated({
      externalSubscriptionId: saved.externalSubscriptionId,
      terminatedAt: new Date('2032-01-01T00:00:00Z'),
    });

    await expect(repository.findById(saved.id)).resolves.toMatchObject({
      subscriptionTerminatedAt: new Date('2030-02-01T00:00:00Z'),
      retainUntil: new Date('2031-02-01T00:00:00Z'),
    });
  });

  it('starts legal retention when reconciliation heals a missed cancellation webhook', async () => {
    const user = await createUser(db, cleanup);
    const externalSubscriptionId = `sub_${randomUUID().replaceAll('-', '')}`;
    const externalCustomerId = `cus_${randomUUID().replaceAll('-', '')}`;
    const repository = new DrizzleRenewalConsentRecordRepository(db);
    const saved = await repository.save({
      ...consentInput(
        user.id,
        `cs_${randomUUID()}`,
        new Date('2017-01-01T00:00:00Z'),
      ),
      externalCustomerId,
      externalSubscriptionId,
    });
    consentIds.push(saved.id);
    await db.insert(stripeSubscriptions).values({
      userId: user.id,
      stripeSubscriptionId: externalSubscriptionId,
      status: 'active',
      priceId: 'price_test_monthly',
      currentPeriodEnd: new Date('2021-01-01T00:00:00Z'),
      cancelAtPeriodEnd: false,
    });
    const canceledSubscription = {
      id: externalSubscriptionId,
      customer: externalCustomerId,
      status: 'canceled' as const,
      cancel_at_period_end: false,
      start_date: 1_696_000_000,
      billing_cycle_anchor: 1_696_604_800,
      metadata: { user_id: user.id },
      items: {
        data: [
          {
            current_period_end: 1_609_459_200,
            price: { id: 'price_test_monthly' },
          },
        ],
      },
    };
    // Stripe already canceled the Subscription the missed webhook announced.
    const stripe = new FakeStripeCheckoutClient();
    stripe.seedSubscription(canceledSubscription);

    await expect(
      reconcileStripeSubscriptions(
        { limit: 1, offset: 0, dryRun: false, concurrency: 1 },
        {
          stripe,
          priceIds: {
            monthly: 'price_test_monthly',
            annual: 'price_test_annual',
          },
          logger: new FakeLogger(),
          operationalAlerts: new FakeOperationalAlerts(),
          now: () => new Date('2021-01-01T00:00:00Z'),
          listLocalSubscriptions: async () => [
            {
              userId: user.id,
              stripeSubscriptionId: externalSubscriptionId,
              version: 0,
            },
          ],
          transaction: (fn) =>
            db.transaction((tx) =>
              fn({
                subscriptions: new DrizzleSubscriptionRepository(tx, {
                  monthly: 'price_test_monthly',
                  annual: 'price_test_annual',
                }),
                stripeCustomers: new DrizzleStripeCustomerRepository(tx),
                renewalConsentRecords:
                  new DrizzleRenewalConsentRecordRepository(tx),
              }),
            ),
        },
      ),
    ).resolves.toMatchObject({ updated: 1, failed: 0 });
    await expect(repository.findById(saved.id)).resolves.toMatchObject({
      subscriptionTerminatedAt: new Date('2021-01-01T00:00:00Z'),
      retainUntil: new Date('2022-01-01T00:00:00Z'),
    });
    await expect(
      repository.pruneExpired({
        before: new Date('2021-12-31T23:59:59Z'),
        limit: 1,
      }),
    ).resolves.toBe(0);
    await expect(
      repository.pruneExpired({
        before: new Date('2022-01-01T00:00:00Z'),
        limit: 1,
      }),
    ).resolves.toBe(1);
  });

  it.each([0, -1, 1.5])(
    'returns 0 from pruneExpired without touching the database when limit is %s',
    async (limit) => {
      const execute = vi.spyOn(PostgresJsPreparedQuery.prototype, 'execute');
      const repository = new DrizzleRenewalConsentRecordRepository(db);

      await expect(
        repository.pruneExpired({
          before: new Date('2026-09-01T00:00:00.000Z'),
          limit,
        }),
      ).resolves.toBe(0);
      expect(execute).not.toHaveBeenCalled();
    },
  );
});

runTrialCheckoutConsentContract(
  'DrizzleRenewalConsentRecordRepository',
  () => ({
    async seed(createRecord) {
      const user = await createUser(db, cleanup);
      const repository = new DrizzleRenewalConsentRecordRepository(db);
      const record = await repository.save(createRecord(user.id));
      consentIds.push(record.id);
      return { repository, userId: user.id };
    },
  }),
);

runRenewalConsentTerminationContract(
  'DrizzleRenewalConsentRecordRepository',
  async () => ({
    async seed(input) {
      const user = await createUser(db, cleanup);
      const repository = new DrizzleRenewalConsentRecordRepository(primary.db);
      const competingRepository = new DrizzleRenewalConsentRecordRepository(
        competing.db,
      );
      const record = await repository.save(
        terminationConsentInput(user.id, input),
      );
      consentIds.push(record.id);
      return { record, repository, competingRepository };
    },
  }),
);

describe('daily Checkout consent check', () => {
  const now = new Date('2026-12-27T09:00:00Z');
  const startedBy = new Date('2026-12-27T08:00:00Z');
  const old = new Date('2026-01-01T00:00:00Z');
  const recent = new Date(startedBy.getTime() + 1);
  const future = new Date(now.getTime() + 1);
  const gaps = () => countCheckoutConsentGaps({ now, startedBy }, { db });
  const count = async () => (await gaps()).missingConsents;

  async function seed(
    overrides: Partial<typeof stripeSubscriptions.$inferInsert> = {},
  ) {
    const user = await createUser(db, cleanup);
    const stripeSubscriptionId = `sub_${randomUUID()}`;
    await db.insert(stripeSubscriptions).values({
      userId: user.id,
      stripeSubscriptionId,
      priceId: 'price_monthly',
      status: 'active',
      currentPeriodEnd: future,
      startedAt: startedBy,
      createdAt: old,
      updatedAt: now,
      ...overrides,
    });
    return { userId: user.id, externalSubscriptionId: stripeSubscriptionId };
  }

  it('reports both Checkout gaps at one hour and logs a clean check before then', async () => {
    const isolated = createIntegrationDb();
    const logger = new FakeLogger();
    const alerts = new FakeOperationalAlerts();
    const run = (at: Date) =>
      checkCheckoutConsent({
        now: at,
        countGaps: (window) =>
          countCheckoutConsentGaps(window, { db: isolated.db }),
        logger,
        alerts,
      });
    try {
      // The watch scans every current subscription. Give this connection
      // its own rows for an exact zero, independent of other fixtures.
      await isolated.sql`CREATE TEMPORARY TABLE stripe_subscriptions
        (LIKE public.stripe_subscriptions INCLUDING ALL)`;
      const repo = new DrizzleRenewalConsentRecordRepository(db);
      for (const withAgreement of [true, true, false, false, false]) {
        const user = await createUser(db, cleanup);
        const externalSubscriptionId = `sub_${randomUUID()}`;
        await isolated.db.insert(stripeSubscriptions).values({
          userId: user.id,
          stripeSubscriptionId: externalSubscriptionId,
          status: 'active',
          priceId: 'price_monthly',
          startedAt: startedBy,
          currentPeriodEnd: future,
        });
        if (withAgreement) {
          const record = await repo.save({
            ...consentInput(user.id),
            externalSubscriptionId,
          });
          consentIds.push(record.id);
        }
      }
      const clean = { missingConsents: 0, missingAcknowledgments: 0 };
      expect(await run(new Date(now.getTime() - 1))).toEqual(clean);
      expect(alerts.raised).toEqual([]);
      expect(logger.infoCalls).toContainEqual({
        msg: 'Checkout consent check completed',
        context: clean,
      });
      expect(await run(now)).toEqual({
        missingConsents: 3,
        missingAcknowledgments: 2,
      });
      expect(alerts.raised).toEqual([
        { kind: 'checkout_consent_missing', count: 3 },
        { kind: 'checkout_acknowledgment_missing', count: 2 },
      ]);
      expect(logger.errorCalls).toEqual([
        { msg: 'Initial Checkout consent missing', context: { count: 3 } },
        { msg: 'Checkout acknowledgment missing', context: { count: 2 } },
      ]);
    } finally {
      await closeConnection(isolated.sql);
    }
  });

  it('detects a subscription with no completion after grace, including a returning user with an old creation date', async () => {
    const before = await count();
    await seed({ startedAt: recent });
    await seed({ startedAt: null, createdAt: recent });
    await seed({ currentPeriodEnd: now });
    await seed({ currentPeriodEnd: old });
    for (const status of [
      'incomplete',
      'incomplete_expired',
      'canceled',
    ] as const)
      await seed({ status });
    expect(await count()).toBe(before);
    await seed({ startedAt: null, createdAt: startedBy });
    expect(await count()).toBe(before + 1);
    for (const status of [
      'active',
      'past_due',
      'trialing',
      'paused',
      'unpaid',
    ] as const) {
      await seed({ status, cancelAtPeriodEnd: true });
    }
    expect(await count()).toBe(before + 6);
  });

  it('reports an older agreement without a linked acknowledgment and accepts any delivery status or destination', async () => {
    const before = await gaps();
    const current = await seed();
    const repo = new DrizzleRenewalConsentRecordRepository(db);
    const record = await repo.save({
      ...consentInput(current.userId),
      ...current,
    });
    consentIds.push(record.id);
    expect(await gaps()).toEqual({
      ...before,
      missingAcknowledgments: before.missingAcknowledgments + 1,
    });
    await db.insert(renewalNoticeDeliveries).values({
      noticeKind: 'acknowledgment',
      consentRecordId: record.id,
      disclosureVersion: record.disclosureVersion,
      destination: 'original@example.com',
      providerIdempotencyKey: randomUUID(),
      payloadSnapshot: 'Original copy',
      payloadHash: 'a'.repeat(64),
      status: 'queued',
    });
    expect(await gaps()).toEqual(before);
    await db
      .update(renewalNoticeDeliveries)
      .set({ status: 'terminal_failure' })
      .where(eq(renewalNoticeDeliveries.consentRecordId, record.id));
    expect(await gaps()).toEqual(before);
  });

  it('requires an initial Checkout record for that subscription even with setup, price-change or earlier subscription evidence', async () => {
    const before = await count();
    const current = await seed();
    const repo = new DrizzleRenewalConsentRecordRepository(db);
    const initial = { ...consentInput(current.userId), ...current };
    const save = async (input: typeof initial) => {
      const row = await repo.save(input);
      consentIds.push(row.id);
    };
    await save({
      ...initial,
      externalSubscriptionId: `sub_${randomUUID()}`,
      checkoutSessionId: `cs_${randomUUID()}`,
    });
    await save({
      ...initial,
      consentSource: 'stripe_setup',
      setupSessionId: `cs_${randomUUID()}`,
      checkoutSessionId: null,
    });
    await save({
      ...initial,
      consentKind: 'price_increase',
      checkoutSessionId: `cs_${randomUUID()}`,
      priorAmountCents: 2000,
      proposedAmountCents: 2900,
      effectiveRenewalAt: future,
    });
    expect(await count()).toBe(before + 1);
    const originalBuyer = await createUser(db, cleanup);
    await save({ ...initial, userId: originalBuyer.id });
    await db.delete(users).where(eq(users.id, originalBuyer.id));
    expect(
      await repo.findBySource({
        checkoutSessionId: initial.checkoutSessionId ?? '',
      }),
    ).toMatchObject({ userId: null });
    expect(await count()).toBe(before);
  });
});
