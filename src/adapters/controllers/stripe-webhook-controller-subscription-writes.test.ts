import { describe, expect, it } from 'vitest';
import {
  FakeRenewalConsentRecordRepository,
  FakeStripeEventRepository,
  FakeSubscriptionRepository,
} from '@/src/application/test-helpers/fakes';
import {
  createTestWebhookInitialSubscriptionConsent,
  createTestWebhookSubscriptionUpdate,
} from '@/src/application/test-helpers/webhook-event-results';
import { newRenewalConsentRecord } from '@/src/domain/entities';
import { createSubscription } from '@/src/domain/test-helpers';
import { processStripeWebhook } from './stripe-webhook-controller';
import {
  createRollbackAwareStripeWebhookTestHarness,
  createStripeWebhookTestHarness,
  createWebhookPaymentGateway,
} from './test-helpers/stripe-webhook-controller-harness';

class MarkProcessedFailingStripeEventRepository extends FakeStripeEventRepository {
  override async markProcessed(): Promise<never> {
    throw new Error('mark processed failed');
  }
}

class WriteGuardRejectingSubscriptionRepository extends FakeSubscriptionRepository {
  override async upsert() {
    return {
      persisted: false as const,
      reason: 'write_guard_rejected' as const,
      current: createSubscription(),
    };
  }
}

// A stored consent record for one subscription, accepted 2026-08-06, so its
// three-year floor is 2029-08-06.
function consentRecordFor(input: {
  userId: string;
  externalSubscriptionId: string;
  checkoutSessionId: string;
}) {
  return newRenewalConsentRecord({
    userId: input.userId,
    consumerReference: 'a'.repeat(64),
    externalCustomerId: 'cus_123',
    externalSubscriptionId: input.externalSubscriptionId,
    checkoutSessionId: input.checkoutSessionId,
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
    disclosureSnapshot: 'Exact disclosure.',
    disclosureVersion: '2026-08-05',
    termsVersion: '2026-08-05',
    termsHash: 'terms-hash',
    consentSource: 'stripe_checkout',
    acceptedAt: new Date('2026-08-06T12:00:00Z'),
    consentKind: 'initial_offer',
    priorAmountCents: null,
    proposedAmountCents: null,
    effectiveRenewalAt: null,
  });
}

// A user whose stored row is a current, active subscription, so the write
// guard declines an event for any other subscription of theirs.
async function subscriptionsWithCurrentActiveRow(input: {
  userId: string;
  now: Date;
}) {
  const subscriptions = new FakeSubscriptionRepository([], () => input.now);
  await subscriptions.upsert({
    userId: input.userId,
    externalSubscriptionId: 'sub_current',
    plan: 'monthly',
    status: 'active',
    currentPeriodEnd: new Date('2026-11-06T12:00:00Z'),
    cancelAtPeriodEnd: false,
    startedAt: new Date('2026-08-06T12:00:00Z'),
    billingCycleAnchor: new Date('2026-08-06T12:00:00Z'),
    expectedVersion: null,
  });
  return subscriptions;
}

// A Checkout-completed event carrying both the subscription write and the
// initial renewal consent accepted in that Session.
function checkoutConsentEvent(input: {
  eventId: string;
  userId: string;
  checkoutSessionId: string;
}) {
  const consent = createTestWebhookInitialSubscriptionConsent({
    userId: input.userId,
    checkoutSessionId: input.checkoutSessionId,
  });
  const paymentGateway = createWebhookPaymentGateway({
    eventId: input.eventId,
    type: 'checkout.session.completed',
    subscriptionUpdate: createTestWebhookSubscriptionUpdate({
      userId: input.userId,
      currentPeriodEnd: new Date('2026-09-06T12:00:00Z'),
    }),
    completedSubscriptionCheckout: {
      sessionId: consent.checkoutSessionId,
      externalCustomerId: consent.externalCustomerId,
      consent: { kind: 'verified', evidence: consent },
    },
  });
  return { consent, paymentGateway };
}

// A user's current active row, then an event for a different Subscription of
// theirs: the event is recorded as processed, but neither the row nor the
// customer mapping changes.
async function expectCurrentActiveRowSurvives(event: {
  eventId: string;
  type: 'customer.subscription.deleted' | 'customer.subscription.updated';
  externalSubscriptionId: string;
  status: 'canceled' | 'unpaid';
  currentPeriodEnd: Date;
}) {
  const userId = crypto.randomUUID();
  const now = new Date('2026-06-12T00:00:00.000Z');
  const subscriptions = new FakeSubscriptionRepository([], () => now);
  await subscriptions.upsert({
    userId,
    externalSubscriptionId: 'sub_current',
    plan: 'monthly',
    status: 'active',
    currentPeriodEnd: new Date('2026-06-13T00:00:00.000Z'),
    cancelAtPeriodEnd: false,
    startedAt: new Date('2026-01-22T00:00:00.000Z'),
    billingCycleAnchor: new Date('2026-02-01T00:00:00.000Z'),
    expectedVersion: null,
  });
  const paymentGateway = createWebhookPaymentGateway({
    eventId: event.eventId,
    type: event.type,
    subscriptionUpdate: createTestWebhookSubscriptionUpdate({
      userId,
      externalSubscriptionId: event.externalSubscriptionId,
      status: event.status,
      currentPeriodEnd: event.currentPeriodEnd,
    }),
  });
  const { deps, stripeEvents, stripeCustomers } =
    createStripeWebhookTestHarness({ paymentGateway, subscriptions });

  await expect(
    processStripeWebhook(deps, { rawBody: 'raw', signature: 'sig' }),
  ).resolves.toBeUndefined();

  await expect(
    subscriptions.findByExternalSubscriptionId('sub_current'),
  ).resolves.toMatchObject({
    userId,
    status: 'active',
    currentPeriodEnd: new Date('2026-06-13T00:00:00.000Z'),
  });
  await expect(
    subscriptions.findByExternalSubscriptionId(event.externalSubscriptionId),
  ).resolves.toBeNull();
  await expect(stripeEvents.lock(event.eventId)).resolves.toMatchObject({
    processedAt: expect.any(Date),
    error: null,
  });
  await expect(stripeCustomers.findByUserId(userId)).resolves.toBeNull();
}

describe('processStripeWebhook subscription writes', () => {
  it('starts legal retention from a persisted subscription termination', async () => {
    const userId = crypto.randomUUID();
    const renewalConsents = new FakeRenewalConsentRecordRepository();
    await renewalConsents.save(
      consentRecordFor({
        userId,
        externalSubscriptionId: 'sub_123',
        checkoutSessionId: 'cs_checkout_123',
      }),
    );
    const processedAt = new Date('2026-10-06T12:00:05Z');
    const paymentGateway = createWebhookPaymentGateway({
      eventId: 'evt_subscription_deleted',
      type: 'customer.subscription.deleted',
      occurredAt: new Date('2026-10-06T12:00:00Z'),
      subscriptionUpdate: createTestWebhookSubscriptionUpdate({
        userId,
        status: 'canceled',
        currentPeriodEnd: new Date('2026-10-06T12:00:00Z'),
      }),
    });
    const { deps } = createStripeWebhookTestHarness({
      paymentGateway,
      renewalConsents,
      now: () => processedAt,
    });

    await processStripeWebhook(deps, { rawBody: 'raw', signature: 'sig' });

    expect(renewalConsents.snapshot()).toEqual([
      expect.objectContaining({
        subscriptionTerminatedAt: processedAt,
        retainUntil: new Date('2029-08-06T12:00:00Z'),
      }),
    ]);
  });

  // BUG-386: the webhook reads the subscription's current state for every
  // event, so an event created before the cancellation can report `canceled`.
  // Its creation time would start the one-year clock before the termination.
  it('starts legal retention at the processing time when an older event is first processed after the cancellation', async () => {
    const userId = crypto.randomUUID();
    const renewalConsents = new FakeRenewalConsentRecordRepository();
    await renewalConsents.save(
      consentRecordFor({
        userId,
        externalSubscriptionId: 'sub_123',
        checkoutSessionId: 'cs_checkout_123',
      }),
    );
    const eventCreatedAt = new Date('2028-09-01T12:00:00Z');
    const processedAt = new Date('2028-10-06T12:00:00Z');
    const paymentGateway = createWebhookPaymentGateway({
      eventId: 'evt_updated_before_cancellation',
      type: 'customer.subscription.updated',
      occurredAt: eventCreatedAt,
      subscriptionUpdate: createTestWebhookSubscriptionUpdate({
        userId,
        status: 'canceled',
        currentPeriodEnd: new Date('2028-10-05T12:00:00Z'),
      }),
    });
    const { deps } = createStripeWebhookTestHarness({
      paymentGateway,
      renewalConsents,
      now: () => processedAt,
    });

    await processStripeWebhook(deps, { rawBody: 'raw', signature: 'sig' });

    // One year after the processing time outlasts the three-year floor, so
    // the earlier creation time would have ended retention a month sooner.
    expect(renewalConsents.snapshot()).toEqual([
      expect.objectContaining({
        subscriptionTerminatedAt: processedAt,
        retainUntil: new Date('2029-10-06T12:00:00Z'),
      }),
    ]);
  });

  // BUG-386: the stored row names another subscription that is current and
  // entitled, so the canceled one's write is declined. Its consent records
  // are still terminated, or the retention cleanup never deletes them.
  it('starts legal retention when the write guard declines a canceled subscription', async () => {
    const userId = crypto.randomUUID();
    const processedAt = new Date('2026-10-07T12:00:00Z');
    const subscriptions = await subscriptionsWithCurrentActiveRow({
      userId,
      now: processedAt,
    });
    const renewalConsents = new FakeRenewalConsentRecordRepository();
    const keptConsent = await renewalConsents.save(
      consentRecordFor({
        userId,
        externalSubscriptionId: 'sub_current',
        checkoutSessionId: 'cs_checkout_current',
      }),
    );
    const duplicateConsent = await renewalConsents.save(
      consentRecordFor({
        userId,
        externalSubscriptionId: 'sub_duplicate',
        checkoutSessionId: 'cs_checkout_duplicate',
      }),
    );
    const paymentGateway = createWebhookPaymentGateway({
      eventId: 'evt_duplicate_deleted',
      type: 'customer.subscription.deleted',
      occurredAt: new Date('2026-10-07T11:59:58Z'),
      subscriptionUpdate: createTestWebhookSubscriptionUpdate({
        userId,
        externalSubscriptionId: 'sub_duplicate',
        status: 'canceled',
        currentPeriodEnd: new Date('2026-10-07T11:59:58Z'),
      }),
    });
    const { deps, stripeEvents } = createStripeWebhookTestHarness({
      paymentGateway,
      subscriptions,
      renewalConsents,
      now: () => processedAt,
    });

    await processStripeWebhook(deps, { rawBody: 'raw', signature: 'sig' });

    await expect(subscriptions.findByUserId(userId)).resolves.toMatchObject({
      status: 'active',
    });
    await expect(
      renewalConsents.findById(duplicateConsent.id),
    ).resolves.toMatchObject({
      subscriptionTerminatedAt: processedAt,
      retainUntil: new Date('2029-08-06T12:00:00Z'),
    });
    await expect(
      renewalConsents.findById(keptConsent.id),
    ).resolves.toMatchObject({ subscriptionTerminatedAt: null });
    await expect(
      stripeEvents.lock('evt_duplicate_deleted'),
    ).resolves.toMatchObject({ processedAt: expect.any(Date), error: null });
  });

  it('does not start legal retention when the declined subscription is not canceled', async () => {
    const userId = crypto.randomUUID();
    const processedAt = new Date('2026-10-07T12:00:00Z');
    const subscriptions = await subscriptionsWithCurrentActiveRow({
      userId,
      now: processedAt,
    });
    const renewalConsents = new FakeRenewalConsentRecordRepository();
    const duplicateConsent = await renewalConsents.save(
      consentRecordFor({
        userId,
        externalSubscriptionId: 'sub_duplicate',
        checkoutSessionId: 'cs_checkout_duplicate',
      }),
    );
    const paymentGateway = createWebhookPaymentGateway({
      eventId: 'evt_duplicate_unpaid',
      type: 'customer.subscription.updated',
      subscriptionUpdate: createTestWebhookSubscriptionUpdate({
        userId,
        externalSubscriptionId: 'sub_duplicate',
        status: 'unpaid',
        currentPeriodEnd: new Date('2026-11-07T12:00:00Z'),
      }),
    });
    const { deps } = createStripeWebhookTestHarness({
      paymentGateway,
      subscriptions,
      renewalConsents,
      now: () => processedAt,
    });

    await processStripeWebhook(deps, { rawBody: 'raw', signature: 'sig' });

    await expect(
      renewalConsents.findById(duplicateConsent.id),
    ).resolves.toMatchObject({ subscriptionTerminatedAt: null });
  });

  it('persists subscription Checkout consent in the subscription webhook transaction', async () => {
    const userId = crypto.randomUUID();
    const { consent, paymentGateway } = checkoutConsentEvent({
      eventId: 'evt_checkout_consent',
      userId,
      checkoutSessionId: 'cs_checkout_123',
    });
    const { deps, renewalConsents, renewalNoticeDeliveries } =
      createRollbackAwareStripeWebhookTestHarness({ paymentGateway });

    await processStripeWebhook(deps, { rawBody: 'raw', signature: 'sig' });

    expect(renewalConsents.snapshot()).toEqual([
      expect.objectContaining({
        userId,
        checkoutSessionId: 'cs_checkout_123',
        setupSessionId: null,
        cancellationDeadline: new Date('2026-09-06T12:00:00Z'),
        trialEndsAt: null,
        disclosureSnapshot: consent.disclosureSnapshot,
        acceptedAt: consent.acceptedAt,
      }),
    ]);
    expect(renewalNoticeDeliveries.records).toEqual([
      expect.objectContaining({
        noticeKind: 'acknowledgment',
        consentRecordId: renewalConsents.snapshot()[0]?.id,
        status: 'queued',
        createdAt: new Date('2026-08-07T12:00:00.000Z'),
      }),
    ]);
  });

  it('rolls back the acknowledgment row when the webhook transaction fails after queueing', async () => {
    const { paymentGateway } = checkoutConsentEvent({
      eventId: 'evt_checkout_ack_rollback',
      userId: crypto.randomUUID(),
      checkoutSessionId: 'cs_checkout_ack_rollback',
    });
    const stripeEvents = new MarkProcessedFailingStripeEventRepository();
    const { deps, renewalConsents, renewalNoticeDeliveries } =
      createRollbackAwareStripeWebhookTestHarness({
        paymentGateway,
        stripeEvents,
      });

    await expect(
      processStripeWebhook(deps, { rawBody: 'raw', signature: 'sig' }),
    ).rejects.toThrow('mark processed failed');

    expect(renewalConsents.snapshot()).toEqual([]);
    expect(renewalNoticeDeliveries.records).toEqual([]);
  });

  it('does not persist consent when the subscription write guard rejects the update', async () => {
    const { paymentGateway } = checkoutConsentEvent({
      eventId: 'evt_checkout_consent_rejected',
      userId: crypto.randomUUID(),
      checkoutSessionId: 'cs_checkout_rejected',
    });
    const subscriptions = new WriteGuardRejectingSubscriptionRepository();
    const { deps, renewalConsents, acknowledgment } =
      createStripeWebhookTestHarness({
        paymentGateway,
        subscriptions,
      });

    await processStripeWebhook(deps, { rawBody: 'raw', signature: 'sig' });

    expect(renewalConsents.snapshot()).toEqual([]);
    expect(acknowledgment.operationalAlerts.raised).toContainEqual({
      kind: 'checkout_consent_unusable',
      count: 1,
    });
  });

  it('does not let a superseded terminal subscription webhook overwrite a current active row', async () => {
    await expectCurrentActiveRowSurvives({
      eventId: 'evt_superseded_canceled',
      type: 'customer.subscription.deleted',
      externalSubscriptionId: 'sub_superseded',
      status: 'canceled',
      currentPeriodEnd: new Date('2026-06-01T00:00:00.000Z'),
    });
  });

  it('does not let a different unpaid subscription webhook overwrite a current active row', async () => {
    await expectCurrentActiveRowSurvives({
      eventId: 'evt_duplicate_unpaid',
      type: 'customer.subscription.updated',
      externalSubscriptionId: 'sub_unpaid',
      status: 'unpaid',
      currentPeriodEnd: new Date('2026-07-13T00:00:00.000Z'),
    });
  });

  it('updates stale stripe customer mappings in webhook context instead of failing', async () => {
    const userId = crypto.randomUUID();
    const paymentGateway = createWebhookPaymentGateway({
      eventId: 'evt_customer_remap',
      type: 'customer.subscription.updated',
      subscriptionUpdate: createTestWebhookSubscriptionUpdate({
        userId,
        externalCustomerId: 'cus_new',
      }),
    });
    const { deps, stripeCustomers } = createStripeWebhookTestHarness({
      paymentGateway,
    });
    await stripeCustomers.insert(userId, 'cus_old');

    await expect(
      processStripeWebhook(deps, { rawBody: 'raw', signature: 'sig' }),
    ).resolves.toBeUndefined();

    await expect(stripeCustomers.findByUserId(userId)).resolves.toEqual({
      stripeCustomerId: 'cus_new',
    });
  });

  // DEBT-414 F02: the yearly reminder for a monthly plan is located from the
  // service start and billing anchor, so the webhook write stores both.
  it('stores the service start and billing anchor with the subscription', async () => {
    const userId = crypto.randomUUID();
    const startedAt = new Date('2026-01-24T15:00:00.000Z');
    const billingCycleAnchor = new Date('2026-01-31T15:00:00.000Z');
    const paymentGateway = createWebhookPaymentGateway({
      eventId: 'evt_subscription_anchor',
      type: 'customer.subscription.updated',
      subscriptionUpdate: createTestWebhookSubscriptionUpdate({
        userId,
        startedAt,
        billingCycleAnchor,
      }),
    });
    const { deps, subscriptions } = createStripeWebhookTestHarness({
      paymentGateway,
    });

    await processStripeWebhook(deps, { rawBody: 'raw', signature: 'sig' });

    await expect(subscriptions.findByUserId(userId)).resolves.toMatchObject({
      startedAt,
      billingCycleAnchor,
    });
  });
});
