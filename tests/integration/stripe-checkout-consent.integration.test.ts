import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import {
  renewalConsentRecords,
  renewalNoticeDeliveries,
  stripeCustomers,
  stripeSubscriptions,
  users,
} from '@/db/schema';
import {
  checkCheckoutConsent,
  countCheckoutConsentGaps,
} from '@/src/adapters/jobs/checkout-consent-watch';
import { DAY_MS } from '@/src/domain/services';
import {
  cleanupAfterEach,
  closeConnection,
  createCleanupState,
  createIntegrationDb,
} from './helpers';
import {
  checkoutFixture,
  cleanCheckoutEvidence,
} from './stripe-checkout-consent-test-helpers';

const primary = createIntegrationDb();
const competing = createIntegrationDb();
const { db } = primary;
const cleanup = createCleanupState();
const sessions: string[] = [];
const fixture = (options?: Parameters<typeof checkoutFixture>[3]) =>
  checkoutFixture(db, cleanup, sessions, options);

afterEach(async () => {
  await cleanCheckoutEvidence(db, sessions);
  await cleanupAfterEach(db, cleanup);
});
afterAll(async () => {
  await Promise.all([
    closeConnection(primary.sql),
    closeConnection(competing.sql),
  ]);
});

const exception = { kind: 'checkout_consent_unusable', count: 1 };
type Checkout = Awaited<ReturnType<typeof fixture>>;
async function expectOneAgreement(checkout: Checkout) {
  const { consents, deliveries } = await checkout.read();
  expect(consents).toEqual([
    expect.objectContaining({
      userId: checkout.user.id,
      stripeSubscriptionId: checkout.subscriptionId,
      stripeCustomerId: checkout.customerId,
      checkoutSessionId: checkout.sessionId,
      consentSource: 'stripe_checkout',
      consentKind: 'initial_offer',
      acceptedAt: checkout.acceptedAt,
      trialEndsAt: checkout.trialEndsAt,
      cancellationDeadline: checkout.deadline,
      disclosureVersion: checkout.version,
      disclosureSnapshot: checkout.text,
      plan: checkout.terms.plan,
      amountCents: checkout.terms.amountCents,
      termsHash: checkout.terms.termsHash,
      termsVersion: checkout.terms.termsVersion,
      cancellationMethod: checkout.terms.cancellationMethod,
    }),
  ]);
  expect(deliveries).toEqual([
    expect.objectContaining({
      consentRecordId: consents[0]?.id,
      noticeKind: 'acknowledgment',
      destination: checkout.user.email,
      status: 'accepted',
      attemptCount: 1,
    }),
  ]);
  expect(checkout.email.sendInputs).toEqual([
    expect.objectContaining({
      deliveryId: deliveries[0]?.id,
      payload: expect.objectContaining({
        to: checkout.user.email,
        text: expect.stringContaining(checkout.text),
      }),
    }),
  ]);
}

describe('signed subscription Checkout evidence', () => {
  it('detects a missing webhook after Checkout success and clears the gap on late delivery', async () => {
    const checkout = await fixture();
    const atGrace = new Date(checkout.acceptedAt.getTime() + DAY_MS / 24);
    const check = (now: Date) =>
      checkCheckoutConsent({
        now,
        countGaps: (window) => countCheckoutConsentGaps(window, { db }),
        logger: checkout.logger,
        alerts: checkout.alerts,
      });
    const baseline = await countCheckoutConsentGaps(
      { now: atGrace, startedBy: checkout.acceptedAt },
      { db },
    );
    const beforeGrace = new Date(atGrace.getTime() - 1);
    const initial = await check(beforeGrace);
    // The success page compares entitlement against Date.now().
    vi.useFakeTimers({ toFake: ['Date'], now: checkout.observedAt });
    try {
      expect(await checkout.syncSuccess()).toEqual({ status: 'active' });
    } finally {
      vi.useRealTimers();
    }
    expect(await checkout.read()).toMatchObject({
      stored: { stripeSubscriptionId: checkout.subscriptionId },
      consents: [],
      deliveries: [],
      recorded: undefined,
    });
    expect(await check(beforeGrace)).toEqual(initial);
    const count = baseline.missingConsents + 1;
    expect(await check(atGrace)).toEqual({
      ...baseline,
      missingConsents: count,
    });
    expect(checkout.alerts.raised).toContainEqual({
      kind: 'checkout_consent_missing',
      count,
    });
    await checkout.deliver({ now: atGrace });
    await expectOneAgreement(checkout);
    expect(await check(atGrace)).toEqual(baseline);
  });

  it.each([
    { offer: 'paid', plan: 'monthly' },
    { offer: 'paid', plan: 'annual' },
    { offer: 'dated_trial', plan: 'monthly' },
    { offer: 'dated_trial', plan: 'annual' },
    { offer: 'undated_trial', plan: 'monthly' },
    { offer: 'undated_trial', plan: 'annual' },
    { offer: 'inline', plan: 'monthly' },
    { offer: 'inline', plan: 'annual' },
  ] as const)(
    'persists one $plan $offer agreement when a subscription event arrives first',
    {
      meta: {
        ruleProof: {
          file: 'tests/integration/stripe-checkout-consent.integration.test.ts',
          title:
            'persists one $plan $offer agreement when a subscription event arrives first',
        },
      },
    },
    async (options) => {
      const checkout = await fixture(options);
      await checkout.deliver({ subscriptionFirst: true });
      expect(await checkout.read()).toMatchObject({
        stored: { stripeSubscriptionId: checkout.subscriptionId },
        consents: [],
        deliveries: [],
      });
      await checkout.deliver();
      await expectOneAgreement(checkout);
      expect(checkout.alerts.raised).toEqual([]);
    },
  );

  it.each([
    { case: 'no marker', metadata: null },
    { case: 'a different plan', metadata: { renewal_plan: 'annual' } },
    { case: 'a different frequency', metadata: { renewal_frequency: 'year' } },
    { case: 'a wrong amount', metadata: { renewal_amount_cents: '19900' } },
    {
      case: 'a wrong Terms hash',
      metadata: { renewal_terms_hash: 'a'.repeat(64) },
    },
    {
      case: 'a wrong Terms version',
      metadata: { renewal_terms_version: '2026-08-05' },
    },
    {
      case: 'different cancellation terms',
      metadata: { renewal_cancellation_method: 'Call' },
    },
    { case: 'a different buyer', metadata: { renewal_user_id: randomUUID() } },
    {
      case: 'an unregistered text hash',
      metadata: { renewal_disclosure_hash: 'b'.repeat(64) },
    },
  ])(
    'stores the subscription and alerts on $case without a buyer copy',
    {
      meta: {
        ruleProof: {
          file: 'tests/integration/stripe-checkout-consent.integration.test.ts',
          title:
            'stores the subscription and alerts on $case without a buyer copy',
        },
      },
    },
    async ({ metadata }) => {
      const checkout = await fixture({ metadata });
      await checkout.deliver();
      await checkout.deliver();
      expect(await checkout.read()).toMatchObject({
        recorded: { processedAt: expect.any(Date), error: null },
        stored: {
          stripeSubscriptionId: checkout.subscriptionId,
          status: 'active',
        },
        consents: [],
        deliveries: [],
      });
      expect(checkout.email.sendInputs).toEqual([]);
      expect(checkout.alerts.raised).toEqual([exception, exception]);
      expect(checkout.stripe.subscriptions.cancelCalls).toEqual([]);
    },
  );

  it.each([
    {
      offer: 'dated_trial',
      metadata: { renewal_amount_cents: '19900' },
      kind: 'trial_consent_unusable',
    },
    {
      offer: 'undated_trial',
      metadata: { renewal_terms_hash: 'a'.repeat(64) },
      kind: 'checkout_consent_unusable',
    },
    {
      offer: 'inline',
      metadata: { renewal_disclosure_snapshot: 'Not the original offer.' },
      kind: 'checkout_consent_unusable',
    },
  ] as const)(
    'reports an unusable $offer on first delivery and redelivery',
    async ({ offer, metadata, kind }) => {
      const checkout = await fixture({ offer, metadata });
      await checkout.deliver();
      await checkout.deliver();
      expect(await checkout.read()).toMatchObject({
        stored: { stripeSubscriptionId: checkout.subscriptionId },
        recorded: { processedAt: expect.any(Date), error: null },
        consents: [],
        deliveries: [],
      });
      expect(checkout.email.sendInputs).toEqual([]);
      expect(checkout.alerts.raised).toEqual([
        { kind, count: 1 },
        { kind, count: 1 },
      ]);
    },
  );

  it('records one agreement when the signed completion expands both references', async () => {
    const checkout = await fixture({ sessionReferences: 'expanded' });
    await checkout.deliver();
    await expectOneAgreement(checkout);
    expect(checkout.logger.warnCalls).toEqual([]);
  });

  it('withholds the sibling sweep and buyer copy for a different customer on the signed Session', async () => {
    const checkout = await fixture({ sessionReferences: 'different_customer' });
    await checkout.deliver();
    expect(checkout.stripe.listCalls).toEqual([]);
    expect(checkout.stripe.expireCalls).toEqual([]);
    expect(checkout.alerts.raised).toEqual([exception]);
    expect(checkout.logger.errorCalls).toContainEqual({
      msg: 'Checkout consent needs review',
      context: {
        eventId: checkout.eventId,
        reason: 'consent_identity_mismatch',
      },
    });
    expect(await checkout.read()).toMatchObject({
      stored: { stripeSubscriptionId: checkout.subscriptionId },
      consents: [],
      deliveries: [],
    });
    expect(checkout.email.sendInputs).toEqual([]);
  });

  it.each([0, 1_798_286_400.5, 9_000_000_000_000])(
    'never sweeps newer checkouts when the signed event lacks a usable time (%s), even on replay',
    {
      meta: {
        ruleProof: {
          file: 'tests/integration/stripe-checkout-consent.integration.test.ts',
          title:
            'never sweeps newer checkouts when the signed event lacks a usable time (%s), even on replay',
        },
      },
    },
    async (eventTime) => {
      const checkout = await fixture({ eventTime });
      const newer = await checkout.stripe.checkout.sessions.create({
        mode: 'subscription',
        customer: checkout.customerId,
        line_items: [{ price: 'price_original_monthly', quantity: 1 }],
        success_url: 'https://example.com/success',
        cancel_url: 'https://example.com/cancel',
      });
      await checkout.deliver();
      await checkout.deliver();
      expect(checkout.stripe.listCalls).toEqual([]);
      expect(checkout.stripe.expireCalls).toEqual([]);
      expect(
        await checkout.stripe.checkout.sessions.retrieve(newer.id),
      ).toMatchObject({ status: 'open' });
      expect(checkout.alerts.raised).toEqual([exception, exception]);
      expect(await checkout.read()).toMatchObject({
        stored: { stripeSubscriptionId: checkout.subscriptionId },
        consents: [],
        deliveries: [],
      });
    },
  );

  it('rejects a bad delivery signature without an event or a write, then accepts the original', async () => {
    const checkout = await fixture();
    await expect(
      checkout.deliver({ invalidSignature: true }),
    ).rejects.toMatchObject({ code: 'INVALID_WEBHOOK_SIGNATURE' });
    expect(await checkout.read()).toEqual({
      recorded: undefined,
      stored: undefined,
      consents: [],
      deliveries: [],
    });
    expect(checkout.alerts.raised).toEqual([]);
    await checkout.deliver();
    await expectOneAgreement(checkout);
  });

  it.each(['missingUser', 'foreignOwner'] as const)(
    'does not recover or disclose a %s completion on replay',
    async (kind) => {
      const checkout = await fixture({ [kind]: true });
      await checkout.deliver();
      await checkout.deliver();
      const result = await checkout.read();
      expect(result).toMatchObject({
        stored: undefined,
        consents: [],
        deliveries: [],
      });
      if (kind === 'missingUser')
        expect(result.recorded?.processedAt).toBeInstanceOf(Date);
      else expect(result.recorded).toBeUndefined();
      expect(checkout.email.sendInputs).toEqual([]);
      expect(checkout.alerts.raised).toEqual([]);
    },
  );

  it('serializes different event IDs for one Session and ordinary duplicate delivery', async () => {
    const checkout = await fixture();
    await Promise.all([
      checkout.deliver(),
      checkout.deliver({ database: competing.db, anotherEvent: true }),
    ]);
    await checkout.deliver();
    await expectOneAgreement(checkout);
    expect(checkout.alerts.raised).toEqual([]);
  });

  it('never sends a second copy to a changed address, even under another event ID', async () => {
    const checkout = await fixture();
    await checkout.deliver();
    await db
      .update(users)
      .set({ email: `new-${randomUUID()}@example.com` })
      .where(eq(users.id, checkout.user.id));
    await checkout.deliver({ anotherEvent: true });
    await checkout.deliver();
    await expectOneAgreement(checkout);
    expect(checkout.alerts.raised).toEqual([]);
  });

  it('refreshes a processed completion if the stored version changes after the Stripe read', async () => {
    const checkout = await fixture();
    await checkout.deliver({ readerUnavailable: true });
    let reads = 0;
    checkout.stripe.setSubscriptionRetrieveOverride(async (observed) => {
      reads += 1;
      if (reads === 2) {
        // A different writer commits cancellation while this request holds an active read.
        checkout.stripe.markSubscriptionCanceled(checkout.subscriptionId);
        await competing.db
          .update(stripeSubscriptions)
          .set({
            status: 'canceled',
            version: sql`${stripeSubscriptions.version} + 1`,
          })
          .where(eq(stripeSubscriptions.userId, checkout.user.id));
      }
      return observed;
    });
    await checkout.deliver();
    // Discovery, stale observation, fresh observation and the card-only invoice check.
    expect(reads).toBe(4);
    await expectOneAgreement(checkout);
    expect(await checkout.read()).toMatchObject({
      stored: { status: 'canceled', version: 2 },
      consents: [{ subscriptionTerminatedAt: checkout.observedAt }],
    });
  });

  it('recovers one missing agreement under concurrent resends of the same processed event', async () => {
    const checkout = await fixture();
    await checkout.deliver({ readerUnavailable: true });
    const first = await checkout.read();
    expect(first.consents).toEqual([]);
    expect(first.recorded?.processedAt).toBeInstanceOf(Date);
    await Promise.all([
      checkout.deliver(),
      checkout.deliver({ database: competing.db }),
    ]);
    await checkout.deliver();
    await expectOneAgreement(checkout);
    const after = await checkout.read();
    expect(after.stored).toEqual(first.stored);
    expect(after.recorded).toEqual(first.recorded);
    expect(checkout.alerts.raised).toEqual([exception]);
  });

  it('holds the event and user locks before looking up a processed Session', async () => {
    const checkout = await fixture();
    await checkout.deliver({ readerUnavailable: true });
    const probe = async () => {
      const [userLock] = await competing.sql`
        SELECT pg_try_advisory_xact_lock(hashtext(${checkout.user.id})) AS available
      `;
      const events = await competing.sql`
        SELECT 1 FROM stripe_events WHERE id = ${checkout.eventId} FOR UPDATE SKIP LOCKED
      `;
      return { user: userLock?.available, event: events.length === 1 };
    };
    const during: Awaited<ReturnType<typeof probe>>[] = [];
    await checkout.deliver({
      beforeLookup: async () => {
        during.push(await probe());
      },
    });
    expect(during).toEqual([{ user: false, event: false }]);
    expect(await probe()).toEqual({ user: true, event: true });
    await expectOneAgreement(checkout);
  });

  it('serializes recovery across two processed event IDs for one Session', async () => {
    const checkout = await fixture();
    await checkout.deliver({ readerUnavailable: true });
    await checkout.deliver({ readerUnavailable: true, anotherEvent: true });
    const before = await checkout.read();
    await Promise.all([
      checkout.deliver(),
      checkout.deliver({ anotherEvent: true, database: competing.db }),
    ]);
    await expectOneAgreement(checkout);
    expect((await checkout.read()).stored).toEqual(before.stored);
    expect(checkout.alerts.raised).toEqual([exception, exception]);
  });

  it('rolls back interrupted recovery and retries it without altering the processed event', async () => {
    const checkout = await fixture();
    await checkout.deliver({ readerUnavailable: true });
    const before = await checkout.read();
    await expect(checkout.deliver({ interruptQueue: true })).rejects.toThrow(
      'Interrupted before queueing',
    );
    expect(await checkout.read()).toEqual(before);
    expect(checkout.email.sendInputs).toHaveLength(0);
    await checkout.deliver();
    await expectOneAgreement(checkout);
  });

  it('retries an interrupted first delivery with its original evidence', async () => {
    const checkout = await fixture();
    await expect(checkout.deliver({ interruptQueue: true })).rejects.toThrow(
      'Interrupted before queueing',
    );
    expect(await checkout.read()).toMatchObject({
      recorded: { processedAt: null, error: expect.any(String) },
      stored: undefined,
      consents: [],
      deliveries: [],
    });
    await checkout.deliver();
    await expectOneAgreement(checkout);
  });

  it.each([true, false])(
    'refuses a later paid period even on a delayed first report (processed %s)',
    {
      meta: {
        ruleProof: {
          file: 'tests/integration/stripe-checkout-consent.integration.test.ts',
          title:
            'refuses a later paid period even on a delayed first report (processed %s)',
        },
      },
    },
    async (processed) => {
      const checkout = await fixture();
      if (processed) await checkout.deliver({ readerUnavailable: true });
      await checkout.deliver({
        afterRenewal: true,
        now: new Date(checkout.deadline.getTime() + DAY_MS),
      });
      expect(await checkout.read()).toMatchObject({
        recorded: { processedAt: expect.any(Date) },
        consents: [],
        deliveries: [],
      });
      expect(checkout.alerts.raised).toEqual(
        processed ? [exception, exception] : [exception],
      );
      expect(checkout.email.sendInputs).toEqual([]);
    },
  );

  it.each(['dated_trial', 'undated_trial'] as const)(
    'recovers a converted %s from its original end',
    {
      meta: {
        ruleProof: {
          file: 'tests/integration/stripe-checkout-consent.integration.test.ts',
          title: 'recovers a converted %s from its original end',
        },
      },
    },
    async (offer) => {
      const checkout = await fixture({ offer });
      await checkout.deliver({ readerUnavailable: true });
      await checkout.deliver({
        afterRenewal: true,
        now: new Date(checkout.deadline.getTime() + DAY_MS),
      });
      await expectOneAgreement(checkout);
    },
  );

  it('leaves an existing paid agreement alone after renewal and never sends another copy', async () => {
    const checkout = await fixture();
    await checkout.deliver();
    const before = await checkout.read();
    await checkout.deliver({ afterRenewal: true });
    expect(await checkout.read()).toEqual(before);
    expect(checkout.alerts.raised).toEqual([]);
    await expectOneAgreement(checkout);
  });

  it('preserves the original trial agreement and copy when verification later fails', async () => {
    const checkout = await fixture({ offer: 'dated_trial' });
    await checkout.deliver();
    const before = await checkout.read();
    await checkout.deliver({ readerUnavailable: true });
    expect(await checkout.read()).toEqual(before);
    await expectOneAgreement(checkout);
    expect(checkout.alerts.raised).toEqual([
      { kind: 'trial_consent_unusable', count: 1 },
    ]);
  });

  it('never automatically sends an existing agreement with no delivery to a new address', async () => {
    const checkout = await fixture();
    await checkout.deliver();
    const [original] = (await checkout.read()).deliveries;
    if (!original) throw new Error('Expected the original delivery');
    // Reproduce the pre-acknowledgment shape from #741.
    await db
      .delete(renewalNoticeDeliveries)
      .where(eq(renewalNoticeDeliveries.id, original.id));
    await db
      .update(users)
      .set({ email: `changed-${randomUUID()}@example.com` })
      .where(eq(users.id, checkout.user.id));
    const before = await checkout.read();
    await checkout.deliver();
    expect(await checkout.read()).toEqual(before);
    expect(checkout.email.sendInputs).toHaveLength(1);
  });

  it.each([
    { amountCents: 2999 },
    { termsHash: 'a'.repeat(64) },
    { plan: 'annual' },
    { stripeCustomerId: 'cus_wrong' },
    { acceptedAt: new Date('2026-12-26T12:00:01Z') },
    { cancellationDeadline: new Date('2026-12-26T12:00:00Z') },
    { cancellationDeadline: new Date('2027-02-26T12:00:00Z') },
  ] as const)(
    'reports an existing paid agreement conflict after renewal (%j)',
    {
      meta: {
        ruleProof: {
          file: 'tests/integration/stripe-checkout-consent.integration.test.ts',
          title:
            'reports an existing paid agreement conflict after renewal (%j)',
        },
      },
    },
    async (change) => {
      const checkout = await fixture();
      await checkout.deliver();
      await db
        .update(renewalConsentRecords)
        .set(change)
        .where(eq(renewalConsentRecords.checkoutSessionId, checkout.sessionId));
      const before = await checkout.read();
      await checkout.deliver({
        afterRenewal: true,
        now: new Date(checkout.deadline.getTime() + DAY_MS),
      });
      expect(await checkout.read()).toEqual(before);
      expect(checkout.alerts.raised).toEqual([exception]);
      expect(checkout.email.sendInputs).toHaveLength(1);
    },
  );

  it('never replaces an existing conflicting Session or requeues its delivery', async () => {
    const checkout = await fixture();
    await checkout.deliver();
    await db
      .update(renewalConsentRecords)
      .set({ amountCents: 2999 })
      .where(eq(renewalConsentRecords.checkoutSessionId, checkout.sessionId));
    const before = await checkout.read();
    await checkout.deliver();
    expect(await checkout.read()).toEqual(before);
    expect(checkout.email.sendInputs).toHaveLength(1);
    expect(checkout.alerts.raised).toEqual([exception]);
  });

  it.each([
    'customer',
    'plan',
    'subscription',
    'absent subscription',
    'deleted',
  ] as const)(
    'refuses recovery when the local mapping changes (%s)',
    {
      meta: {
        ruleProof: {
          file: 'tests/integration/stripe-checkout-consent.integration.test.ts',
          title: 'refuses recovery when the local mapping changes (%s)',
        },
      },
    },
    async (kind) => {
      const checkout = await fixture();
      await checkout.deliver({ readerUnavailable: true });
      const userId = checkout.user.id;
      if (kind === 'customer')
        await db
          .update(stripeCustomers)
          .set({ stripeCustomerId: `cus_${randomUUID()}` })
          .where(eq(stripeCustomers.userId, userId));
      if (kind === 'subscription')
        await db
          .update(stripeSubscriptions)
          .set({ stripeSubscriptionId: `sub_${randomUUID()}` })
          .where(eq(stripeSubscriptions.userId, userId));
      if (kind === 'plan')
        await db
          .update(stripeSubscriptions)
          .set({ priceId: 'price_original_annual' })
          .where(eq(stripeSubscriptions.userId, userId));
      if (kind === 'absent subscription')
        await db
          .delete(stripeSubscriptions)
          .where(eq(stripeSubscriptions.userId, userId));
      if (kind === 'deleted')
        await db.delete(users).where(eq(users.id, userId));
      const before = await checkout.read();
      await checkout.deliver();
      expect(await checkout.read()).toEqual(before);
      expect(checkout.email.sendInputs).toEqual([]);
      expect(checkout.alerts.raised).toEqual(
        kind === 'deleted' ? [exception] : [exception, exception],
      );
    },
  );

  it.each([
    'canceled',
    'incomplete_expired',
    'active',
    'expired',
    'canceled trial with unusable evidence',
  ] as const)(
    'alerts on a rejected %s completion and replay without displacing the current subscription',
    {
      meta: {
        ruleProof: {
          file: 'tests/integration/stripe-checkout-consent.integration.test.ts',
          title:
            'alerts on a rejected %s completion and replay without displacing the current subscription',
        },
      },
    },
    async (status) => {
      const checkout = await fixture(
        status === 'canceled trial with unusable evidence'
          ? {
              status: 'canceled',
              offer: 'dated_trial',
              metadata: { renewal_trial_end: '1' },
            }
          : { status: status === 'expired' ? 'active' : status },
      );
      const now =
        status === 'expired'
          ? new Date(checkout.deadline.getTime() + DAY_MS)
          : checkout.observedAt;
      const winner = `sub_${randomUUID()}`;
      await db.insert(stripeSubscriptions).values({
        userId: checkout.user.id,
        stripeSubscriptionId: winner,
        status: 'active',
        priceId: 'price_original_monthly',
        currentPeriodEnd: new Date(checkout.deadline.getTime() + 7 * DAY_MS),
      });
      await db.insert(stripeCustomers).values({
        userId: checkout.user.id,
        stripeCustomerId: checkout.customerId,
      });
      await checkout.deliver({ now });
      await checkout.deliver({ now });
      expect(
        checkout.logger.errorCalls.filter(
          ({ msg }) => msg === 'Checkout consent needs review',
        ),
      ).toHaveLength(2);
      expect(await checkout.read()).toMatchObject({
        stored: { stripeSubscriptionId: winner, version: 1 },
        consents: [],
        deliveries: [],
        recorded: { processedAt: expect.any(Date), error: null },
      });
      expect(checkout.alerts.raised).toEqual([
        ...(status === 'active'
          ? [{ kind: 'stripe_duplicate_subscription', count: 1 }]
          : []),
        exception,
        exception,
      ]);
      expect(checkout.email.sendInputs).toEqual([]);
    },
  );

  it('starts retention on observed cancellation even during recovery and keeps it after account deletion', async () => {
    const checkout = await fixture({ status: 'canceled' });
    await checkout.deliver({ readerUnavailable: true });
    const now = new Date(checkout.observedAt.getTime() + DAY_MS);
    await checkout.deliver({ now });
    await expectOneAgreement(checkout);
    await db.delete(users).where(eq(users.id, checkout.user.id));
    await checkout.deliver({ now });
    expect((await checkout.read()).consents).toEqual([
      expect.objectContaining({
        userId: null,
        subscriptionTerminatedAt: now,
        retainUntil: new Date('2029-12-26T12:00:00Z'),
      }),
    ]);
    expect(checkout.email.sendInputs).toHaveLength(1);
  });
});
