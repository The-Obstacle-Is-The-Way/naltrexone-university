import { describe, expect, it } from 'vitest';
import type { WebhookEventResult } from '@/src/application/ports/gateways';
import {
  FakePaymentGateway,
  FakeSubscriptionRepository,
} from '@/src/application/test-helpers/fakes';
import { createTestWebhookSubscriptionUpdate } from '@/src/application/test-helpers/webhook-event-results';
import { processStripeWebhook } from './stripe-webhook-controller';
import {
  createRollbackAwareStripeWebhookTestHarness,
  createStripeWebhookTestHarness,
} from './test-helpers/stripe-webhook-controller-harness';

// BUG-385: once a subscription is stored, the webhook asks the gateway to set
// its invoice payment methods to cards. A failure fails the delivery, so
// Stripe sends it again; an event for a user this environment does not hold
// asks for nothing.
describe('processStripeWebhook card-only invoice payment methods', () => {
  const input = { rawBody: '{}', signature: 'sig' };
  const customer = 'cus_test';

  function subscriptionEvent(
    eventId: string,
    userId: string,
    overrides: Partial<
      Parameters<typeof createTestWebhookSubscriptionUpdate>[0]
    > = {},
  ): WebhookEventResult {
    return {
      eventId,
      type: 'customer.subscription.created',
      subscriptionUpdate: createTestWebhookSubscriptionUpdate({
        userId,
        externalCustomerId: customer,
        ...overrides,
      }),
    };
  }

  function gatewayFor(
    webhookResult: WebhookEventResult,
    cardOnlyInvoicesError?: Error,
  ): FakePaymentGateway {
    return new FakePaymentGateway({
      externalCustomerId: customer,
      checkoutUrl: 'https://stripe/checkout',
      portalUrl: 'https://stripe/portal',
      webhookResult,
      ...(cardOnlyInvoicesError ? { cardOnlyInvoicesError } : {}),
    });
  }

  // Observes, when the step is asked for, whether the subscription it
  // follows is already stored.
  class StorageObservingPaymentGateway extends FakePaymentGateway {
    storedWhenAsked: boolean | null = null;

    constructor(
      webhookResult: WebhookEventResult,
      private readonly isStored: () => Promise<boolean>,
    ) {
      super({
        externalCustomerId: customer,
        checkoutUrl: 'https://stripe/checkout',
        portalUrl: 'https://stripe/portal',
        webhookResult,
      });
    }

    override async restrictSubscriptionInvoicesToCards(
      request: Parameters<
        FakePaymentGateway['restrictSubscriptionInvoicesToCards']
      >[0],
    ): Promise<void> {
      this.storedWhenAsked = await this.isStored();
      return super.restrictSubscriptionInvoicesToCards(request);
    }
  }

  it("asks the gateway to set the stored subscription's invoice payment methods to cards, after storing it", async () => {
    const userId = crypto.randomUUID();
    const subscriptions = new FakeSubscriptionRepository();
    const paymentGateway = new StorageObservingPaymentGateway(
      subscriptionEvent('evt_created', userId),
      async () => (await subscriptions.findByUserId(userId)) !== null,
    );
    // Its transactions work on copies, so the subscription is stored only once
    // the write commits.
    const harness = createRollbackAwareStripeWebhookTestHarness({
      paymentGateway,
      subscriptions,
    });

    await processStripeWebhook(harness.deps, input);

    expect(paymentGateway.cardOnlyInvoiceInputs).toEqual([
      { externalSubscriptionId: 'sub_123' },
    ]);
    expect(paymentGateway.storedWhenAsked).toBe(true);
  });

  it('fails the delivery when the step fails, and asks again when Stripe sends the event again', async () => {
    const userId = crypto.randomUUID();
    const event = subscriptionEvent('evt_step_failed', userId);
    const failing = gatewayFor(event, new Error('update failed'));
    const harness = createStripeWebhookTestHarness({ paymentGateway: failing });

    await expect(processStripeWebhook(harness.deps, input)).rejects.toThrow(
      'update failed',
    );
    const [[eventId, stored] = []] = harness.stripeEvents.snapshot();
    expect(eventId).toBe('evt_step_failed');
    expect(stored?.processedAt).toBeInstanceOf(Date);

    const redelivered = gatewayFor(event);
    await processStripeWebhook(
      { ...harness.deps, paymentGateway: redelivered },
      input,
    );

    expect(redelivered.cardOnlyInvoiceInputs).toEqual([
      { externalSubscriptionId: 'sub_123' },
    ]);
  });

  it('asks for nothing for a user this environment does not hold', async () => {
    const userId = crypto.randomUUID();
    const paymentGateway = gatewayFor(subscriptionEvent('evt_foreign', userId));
    const harness = createStripeWebhookTestHarness({ paymentGateway });
    harness.subscriptions.markUserMissing(userId);

    // The first delivery is acknowledged and recorded as processed, so the
    // second takes the already-processed path.
    await processStripeWebhook(harness.deps, input);
    await processStripeWebhook(harness.deps, input);

    expect(paymentGateway.cardOnlyInvoiceInputs).toEqual([]);
  });

  it('asks for nothing for a subscription the write guard keeps out', async () => {
    const userId = crypto.randomUUID();
    const subscriptions = new FakeSubscriptionRepository();
    const kept = gatewayFor(
      subscriptionEvent('evt_kept', userId, {
        externalSubscriptionId: 'sub_kept',
        currentPeriodEnd: new Date('2099-01-01T00:00:00.000Z'),
      }),
    );
    const harness = createStripeWebhookTestHarness({
      paymentGateway: kept,
      subscriptions,
    });
    await processStripeWebhook(harness.deps, input);

    const keptOut = gatewayFor(
      subscriptionEvent('evt_kept_out', userId, {
        externalSubscriptionId: 'sub_kept_out',
        status: 'canceled',
        currentPeriodEnd: new Date('2026-01-01T00:00:00.000Z'),
      }),
    );
    await processStripeWebhook(
      { ...harness.deps, paymentGateway: keptOut },
      input,
    );

    expect(kept.cardOnlyInvoiceInputs).toEqual([
      { externalSubscriptionId: 'sub_kept' },
    ]);
    expect(keptOut.cardOnlyInvoiceInputs).toEqual([]);
    expect((await subscriptions.findByUserId(userId))?.status).toBe('active');
  });

  it('asks for nothing when Stripe sends again an event whose subscription the write guard kept out', async () => {
    const userId = crypto.randomUUID();
    const subscriptions = new FakeSubscriptionRepository();
    const harness = createStripeWebhookTestHarness({
      paymentGateway: gatewayFor(
        subscriptionEvent('evt_kept', userId, {
          externalSubscriptionId: 'sub_kept',
          currentPeriodEnd: new Date('2099-01-01T00:00:00.000Z'),
        }),
      ),
      subscriptions,
    });
    await processStripeWebhook(harness.deps, input);
    const keptOut = gatewayFor(
      subscriptionEvent('evt_kept_out', userId, {
        externalSubscriptionId: 'sub_kept_out',
        status: 'canceled',
        currentPeriodEnd: new Date('2026-01-01T00:00:00.000Z'),
      }),
    );
    const keptOutDeps = { ...harness.deps, paymentGateway: keptOut };

    // The first delivery is recorded as processed, so the second takes the
    // already-processed path.
    await processStripeWebhook(keptOutDeps, input);
    await processStripeWebhook(keptOutDeps, input);

    expect(keptOut.cardOnlyInvoiceInputs).toEqual([]);
  });
});
