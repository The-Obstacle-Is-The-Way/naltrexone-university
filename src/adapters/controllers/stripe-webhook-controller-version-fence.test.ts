import { describe, expect, it } from 'vitest';
import {
  processStripeWebhook,
  type StripeWebhookDeps,
} from '@/src/adapters/controllers/stripe-webhook-controller';
import type { WebhookEventResult } from '@/src/application/ports/gateways';
import type {
  SubscriptionUpsertInput,
  SubscriptionUpsertResult,
} from '@/src/application/ports/repositories';
import { SUBSCRIPTION_OBSERVATION_MAX_ATTEMPTS } from '@/src/application/shared/persist-subscription-observation';
import {
  FakeLogger,
  FakePaymentGateway,
  FakeRenewalConsentRecordRepository,
  FakeStripeCustomerRepository,
  FakeStripeEventRepository,
  FakeSubscriptionRepository,
  FakeTrialPaymentMethodSetupOperationRepository,
} from '@/src/application/test-helpers/fakes';
import {
  createTestWebhookInitialSubscriptionConsent,
  createTestWebhookSubscriptionUpdate,
} from '@/src/application/test-helpers/webhook-event-results';
import type { SubscriptionStatus } from '@/src/domain/value-objects';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import {
  createStripeWebhookTestHarness,
  createWebhookPaymentGateway,
} from './test-helpers/stripe-webhook-controller-harness';
import { createStripeWebhookRenewalAcknowledgmentTestDeps } from './test-helpers/stripe-webhook-renewal-acknowledgment';

class AlwaysConflictingSubscriptionRepository extends FakeSubscriptionRepository {
  readonly inputs: SubscriptionUpsertInput[] = [];

  override async findObservationVersionByUserId(): Promise<number> {
    return this.inputs.length;
  }

  override async upsert(
    input: SubscriptionUpsertInput,
  ): Promise<SubscriptionUpsertResult> {
    this.inputs.push(input);
    return { persisted: false, reason: 'version_conflict' };
  }
}

// A Checkout completion for `sub_new` whose every Stripe read answers that
// subscription's state at the moment of the read. The first fenced read (the
// second call; the first is the controller's discovery) then holds until
// released, as a request that stalls between its Stripe read and its write.
class HeldCompletionPaymentGateway extends FakePaymentGateway {
  stripeStatus: SubscriptionStatus = 'active';
  readonly readTaken = createDeferred<void>();
  readonly releaseRead = createDeferred<void>();

  constructor(
    private readonly completionAt: (
      status: SubscriptionStatus,
    ) => WebhookEventResult,
  ) {
    super({
      externalCustomerId: 'cus_123',
      checkoutUrl: 'https://stripe/checkout',
      portalUrl: 'https://stripe/portal',
      webhookResult: completionAt('active'),
    });
  }

  override async processWebhookEvent(
    rawBody: string,
    signature: string,
  ): Promise<WebhookEventResult> {
    const read = this.completionAt(this.stripeStatus);
    await super.processWebhookEvent(rawBody, signature);
    if (this.webhookInputs.length === 2) {
      this.readTaken.resolve();
      await this.releaseRead.promise;
    }
    return read;
  }
}

describe('processStripeWebhook observation-version fence', () => {
  // BUG-390: the stored row names a current subscription. A second one's
  // completion reads Stripe, then that subscription is canceled, and its
  // cancel event is declined, since the stored row names the first. The
  // completion's older read must not then be stored, with an unmarked
  // consent record.
  it('stores neither an older read nor its consent after a declined cancel of the same subscription', async () => {
    const userId = crypto.randomUUID();
    const processedAt = new Date('2026-10-07T12:00:00Z');
    const subscriptions = new FakeSubscriptionRepository([], () => processedAt);
    await subscriptions.upsert({
      userId,
      externalSubscriptionId: 'sub_current',
      plan: 'monthly',
      status: 'active',
      currentPeriodEnd: new Date('2026-11-06T12:00:00Z'),
      cancelAtPeriodEnd: false,
      startedAt: new Date('2026-08-06T12:00:00Z'),
      billingCycleAnchor: new Date('2026-08-06T12:00:00Z'),
      expectedVersion: null,
    });
    const stripeEvents = new FakeStripeEventRepository();
    const renewalConsents = new FakeRenewalConsentRecordRepository();
    const completionGateway = new HeldCompletionPaymentGateway((status) => ({
      eventId: 'evt_new_completed',
      type: 'checkout.session.completed',
      subscriptionUpdate: createTestWebhookSubscriptionUpdate({
        userId,
        externalSubscriptionId: 'sub_new',
        status,
        currentPeriodEnd: new Date('2026-11-07T12:00:00Z'),
      }),
      completedSubscriptionCheckout: {
        sessionId: 'cs_checkout_new',
        externalCustomerId: 'cus_123',
        consent: {
          kind: 'verified',
          evidence: createTestWebhookInitialSubscriptionConsent({
            userId,
            externalSubscriptionId: 'sub_new',
            checkoutSessionId: 'cs_checkout_new',
          }),
        },
      },
    }));
    const completion = createStripeWebhookTestHarness({
      paymentGateway: completionGateway,
      stripeEvents,
      subscriptions,
      renewalConsents,
      now: () => processedAt,
    });
    const cancellation = createStripeWebhookTestHarness({
      paymentGateway: createWebhookPaymentGateway({
        eventId: 'evt_new_deleted',
        type: 'customer.subscription.deleted',
        subscriptionUpdate: createTestWebhookSubscriptionUpdate({
          userId,
          externalSubscriptionId: 'sub_new',
          status: 'canceled',
          currentPeriodEnd: new Date('2026-10-07T11:59:58Z'),
        }),
      }),
      stripeEvents,
      subscriptions,
      renewalConsents,
      now: () => processedAt,
    });

    const completed = processStripeWebhook(completion.deps, {
      rawBody: 'raw_completion',
      signature: 'sig',
    });
    await completionGateway.readTaken.promise;
    completionGateway.stripeStatus = 'canceled';
    await processStripeWebhook(cancellation.deps, {
      rawBody: 'raw_cancellation',
      signature: 'sig',
    });
    await expect(
      subscriptions.findExternalSubscriptionIdByUserId(userId),
    ).resolves.toBe('sub_current');
    completionGateway.releaseRead.resolve();
    await completed;

    await expect(
      subscriptions.findExternalSubscriptionIdByUserId(userId),
    ).resolves.toBe('sub_current');
    await expect(subscriptions.findByUserId(userId)).resolves.toMatchObject({
      status: 'active',
      currentPeriodEnd: new Date('2026-11-06T12:00:00Z'),
    });
    expect(
      renewalConsents
        .snapshot()
        .filter((record) => record.subscriptionTerminatedAt === null),
    ).toEqual([]);
    await expect(stripeEvents.lock('evt_new_completed')).resolves.toMatchObject(
      { processedAt: expect.any(Date), error: null },
    );
  });

  it('re-fetches after discovery and persists exhaustion through the failure ledger', async () => {
    const userId = crypto.randomUUID();
    const eventId = 'evt_webhook_version_exhaustion';
    const paymentGateway = new FakePaymentGateway({
      externalCustomerId: 'cus_test',
      checkoutUrl: 'https://stripe.test/checkout',
      portalUrl: 'https://stripe.test/portal',
      webhookResult: {
        eventId,
        type: 'customer.subscription.updated',
        subscriptionUpdate: createTestWebhookSubscriptionUpdate({
          userId,
          currentPeriodEnd: new Date('2030-01-01T00:00:00.000Z'),
        }),
      },
    });
    const stripeEvents = new FakeStripeEventRepository();
    const subscriptions = new AlwaysConflictingSubscriptionRepository();
    const stripeCustomers = new FakeStripeCustomerRepository();
    const trialPaymentMethodSetupOperations =
      new FakeTrialPaymentMethodSetupOperationRepository();
    const renewalConsentRecords = new FakeRenewalConsentRecordRepository();
    const deps = {
      paymentGateway,
      subscriptionVersions: subscriptions,
      logger: new FakeLogger(),
      now: () => new Date('2026-01-01T00:00:00.000Z'),
      ...createStripeWebhookRenewalAcknowledgmentTestDeps().webhook,
      transaction: async (fn) =>
        fn({
          stripeEvents,
          subscriptions,
          stripeCustomers,
          trialPaymentMethodSetupOperations,
          renewalConsentRecords,
          ...createStripeWebhookRenewalAcknowledgmentTestDeps().transaction,
        }),
    } as StripeWebhookDeps;

    await expect(
      processStripeWebhook(deps, { rawBody: 'raw', signature: 'sig' }),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      message: `Subscription observation version conflicted after ${SUBSCRIPTION_OBSERVATION_MAX_ATTEMPTS} attempts`,
    });

    expect(paymentGateway.webhookInputs).toHaveLength(
      SUBSCRIPTION_OBSERVATION_MAX_ATTEMPTS + 1,
    );
    expect(subscriptions.inputs).toHaveLength(
      SUBSCRIPTION_OBSERVATION_MAX_ATTEMPTS,
    );
    const storedEvent = await stripeEvents.lock(eventId);
    expect(storedEvent.processedAt).toBeNull();
    expect(JSON.parse(storedEvent.error ?? '{}')).toEqual({
      name: 'SubscriptionObservationAttemptsExhaustedError',
      code: 'CONFLICT',
    });
    expect(storedEvent.error).not.toContain(
      `Subscription observation version conflicted after ${SUBSCRIPTION_OBSERVATION_MAX_ATTEMPTS} attempts`,
    );
  });
});
