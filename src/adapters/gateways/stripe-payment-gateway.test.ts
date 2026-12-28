import { describe, expect, it, vi } from 'vitest';
import { CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_NAME } from '@/src/adapters/gateways/stripe/stripe-payment-method-configurations';
import { PORTAL_CONFIGURATION_VERSION } from '@/src/adapters/gateways/stripe/stripe-portal-configurations';
import { STRIPE_SUBSCRIPTION_METADATA_E2E_OWNER_FIELD } from '@/src/adapters/shared/stripe-subscription-errors';
import type { StripeClient } from '@/src/adapters/shared/stripe-types';
import {
  FakeLogger,
  FakeOperationalAlerts,
} from '@/src/application/test-helpers/fakes';
import { createTestRenewalTerms } from '@/src/application/test-helpers/renewal-terms';
import { loadJsonFixture } from '@/tests/shared/load-json-fixture';
import { NobleSha256Hasher } from './noble-sha256-hasher';
import {
  createStripeConsentStateSignature,
  isValidStripeConsentStateSignature,
} from './stripe/stripe-consent-state';
import {
  FakeStripeCheckoutClient,
  type SeededSubscription,
} from './stripe/test-helpers/fake-stripe-checkout-client';
import { StripePaymentGateway } from './stripe-payment-gateway';

const TEST_WEBHOOK_SECRET = 'whsec_1';
const TEST_PRICE_IDS = { monthly: 'price_m', annual: 'price_a' } as const;
const appUserId = crypto.randomUUID();

type StripeWebhookEventFixture<TObject> = {
  id: string;
  type: string;
  data: { object: TObject };
  [key: string]: unknown;
};

type StripeSubscriptionFixtureObject = {
  metadata?: Record<string, string>;
  [key: string]: unknown;
};

function withSubscriptionUserId<T extends StripeSubscriptionFixtureObject>(
  subscription: T,
  userId = appUserId,
): T {
  return {
    ...subscription,
    metadata: {
      ...(subscription.metadata ?? {}),
      user_id: userId,
    },
  };
}

function createGateway(
  stripe: StripeClient,
  options?: {
    logger?: FakeLogger;
    consentStateSecret?: string;
    webhookE2EOwner?: string;
    nextWebhookSecret?: string;
  },
) {
  return new StripePaymentGateway({
    stripe,
    webhookSecret: TEST_WEBHOOK_SECRET,
    nextWebhookSecret: options?.nextWebhookSecret,
    consentStateSecret:
      options?.consentStateSecret ?? 'consent-state-secret-at-least-32-bytes',
    priceIds: TEST_PRICE_IDS,
    logger: options?.logger ?? new FakeLogger(),
    operationalAlerts: new FakeOperationalAlerts(),
    resolveCheckoutDisclosure: () => null,
    sha256Hasher: new NobleSha256Hasher(),
    ...(options?.webhookE2EOwner
      ? { webhookE2EOwner: options.webhookE2EOwner }
      : {}),
  });
}

// The live Subscription the fake serves: the monthly TEST price, owned by the
// test user unless the metadata says otherwise.
function liveSubscription(
  metadata: Record<string, string> = { user_id: appUserId },
): SeededSubscription {
  return {
    id: 'sub_123',
    customer: 'cus_123',
    status: 'active',
    cancel_at_period_end: false,
    start_date: 1_696_000_000,
    billing_cycle_anchor: 1_696_604_800,
    metadata,
    items: {
      data: [
        {
          current_period_end: 1_700_000_000,
          price: { id: TEST_PRICE_IDS.monthly },
        },
      ],
    },
  };
}

// A fake holding one PaymentMethod, attached to the given customer or none.
function fakeWithPaymentMethod(
  customer: string | null,
): FakeStripeCheckoutClient {
  const stripe = new FakeStripeCheckoutClient();
  stripe.seedPaymentMethod({ id: 'pm_123', customer });
  return stripe;
}

describe('StripePaymentGateway', () => {
  describe('readSubscription', () => {
    it.each([
      [false, null, false],
      [true, null, true],
      [false, 1_700_000_000, true],
      [false, 1_700_000_001, false],
    ] as const)(
      'retrieves only the requested subscription with flag %s and cancel_at %s',
      async (flag, cancelAt, ending) => {
        const stripe = new FakeStripeCheckoutClient();
        stripe.seedSubscription({ ...liveSubscription(), id: 'sub_other' });
        stripe.seedSubscription({
          ...liveSubscription(),
          cancel_at_period_end: flag,
          cancel_at: cancelAt,
        });

        await expect(
          createGateway(stripe).readSubscription({
            externalSubscriptionId: 'sub_123',
          }),
        ).resolves.toMatchObject({
          externalSubscriptionId: 'sub_123',
          externalCustomerId: 'cus_123',
          userId: appUserId,
          status: 'active',
          plan: 'monthly',
          currentPeriodEnd: new Date(1_700_000_000_000),
          cancelAtPeriodEnd: ending,
        });
        expect(stripe.subscriptions.retrieveCalls).toEqual(['sub_123']);
        expect(stripe.subscriptions.listCalls).toEqual([]);
      },
    );

    it('refuses a subscription from a different test owner', async () => {
      const stripe = new FakeStripeCheckoutClient();
      stripe.seedSubscription(
        liveSubscription({ user_id: appUserId, e2e_owner: 'other' }),
      );
      await expect(
        createGateway(stripe, { webhookE2EOwner: 'ours' }).readSubscription({
          externalSubscriptionId: 'sub_123',
        }),
      ).rejects.toMatchObject({ code: 'STRIPE_ERROR' });
    });
  });

  // BUG-321: the blocking subscriptions a refused checkout is synced from.
  describe('listBlockingCustomerSubscriptions', () => {
    it("lists the customer's blocking subscriptions, normalized", async () => {
      const stripe = new FakeStripeCheckoutClient();
      stripe.seedSubscription(liveSubscription());

      await expect(
        createGateway(stripe).listBlockingCustomerSubscriptions({
          externalCustomerId: 'cus_123',
        }),
      ).resolves.toEqual([
        expect.objectContaining({
          userId: appUserId,
          externalCustomerId: 'cus_123',
          externalSubscriptionId: 'sub_123',
          plan: 'monthly',
          status: 'active',
        }),
      ]);
    });

    it('forwards the E2E owner, so another run cannot be synced', async () => {
      const stripe = new FakeStripeCheckoutClient();
      stripe.seedSubscription(
        liveSubscription({ user_id: appUserId, e2e_owner: 'run-a' }),
      );

      await expect(
        createGateway(stripe, {
          webhookE2EOwner: 'run-b',
        }).listBlockingCustomerSubscriptions({ externalCustomerId: 'cus_123' }),
      ).rejects.toMatchObject({ code: 'STRIPE_ERROR' });
    });
  });

  // BUG-343 option 3: the webhook's completion sweep.
  it("expires the customer's other open subscription Checkout Sessions", async () => {
    const stripe = new FakeStripeCheckoutClient();
    const params = {
      mode: 'subscription' as const,
      customer: 'cus_123',
      line_items: [{ price: TEST_PRICE_IDS.monthly, quantity: 1 }],
      success_url: 'https://app/success',
      cancel_url: 'https://app/cancel',
    };
    const completed = await stripe.checkout.sessions.create(params, {
      idempotencyKey: 'seed-completed',
    });
    const other = await stripe.checkout.sessions.create(params, {
      idempotencyKey: 'seed-other',
    });
    stripe.markComplete(completed.id, 'sub_123');

    await createGateway(stripe).expireOtherOpenCheckoutSessions({
      externalCustomerId: 'cus_123',
      keepSessionId: completed.id,
    });

    await expect(
      stripe.checkout.sessions.retrieve(other.id),
    ).resolves.toMatchObject({ status: 'expired' });
  });

  it('keeps trial consent Session creation fail-closed until the dedicated secret is configured', async () => {
    const stripe = new FakeStripeCheckoutClient();
    const gateway = new StripePaymentGateway({
      stripe,
      webhookSecret: TEST_WEBHOOK_SECRET,
      priceIds: TEST_PRICE_IDS,
      logger: new FakeLogger(),
      operationalAlerts: new FakeOperationalAlerts(),
      resolveCheckoutDisclosure: () => null,
      sha256Hasher: new NobleSha256Hasher(),
    });

    await expect(
      gateway.createTrialPaymentMethodSetupSession({
        userId: appUserId,
        email: 'learner@example.com',
        externalCustomerId: 'cus_123',
        externalSubscriptionId: 'sub_123',
        ...createTestRenewalTerms('monthly', true),
        trialEndsAt: new Date('2026-08-13T12:00:00Z'),
        successUrl: 'https://app.example.com/success',
        cancelUrl: 'https://app.example.com/cancel',
      }),
    ).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(stripe.createCalls).toEqual([]);
  });

  // PaymentMethod attach/detach and the Subscription default are the fake's,
  // contracted against Stripe TEST mode; these cases pin the facade's own
  // reconcile, ownership and idempotency-key rules.
  it('attaches a trial payment method and selects it with Session-derived idempotency keys', async () => {
    const stripe = fakeWithPaymentMethod(null);
    stripe.seedSubscription(liveSubscription());
    const gateway = createGateway(stripe);

    await gateway.attachTrialPaymentMethod({
      sessionId: 'cs_setup_123',
      externalPaymentMethodId: 'pm_123',
      externalCustomerId: 'cus_123',
    });
    await gateway.setTrialSubscriptionDefaultPaymentMethod({
      sessionId: 'cs_setup_123',
      externalPaymentMethodId: 'pm_123',
      externalSubscriptionId: 'sub_123',
    });

    expect(stripe.paymentMethods.retrieveCalls).toEqual(['pm_123']);
    expect(stripe.paymentMethods.attachCalls).toEqual([
      {
        paymentMethodId: 'pm_123',
        customer: 'cus_123',
        options: {
          idempotencyKey: 'trial_setup:cs_setup_123:attach_payment_method',
        },
      },
    ]);
    expect(stripe.subscriptions.updateCalls).toEqual([
      {
        subscriptionId: 'sub_123',
        params: { default_payment_method: 'pm_123' },
        options: {
          idempotencyKey: 'trial_setup:cs_setup_123:set_subscription_default',
        },
      },
    ]);
  });

  it('reconciles an already-attached payment method without issuing a second attach', async () => {
    const stripe = fakeWithPaymentMethod('cus_123');

    await createGateway(stripe).attachTrialPaymentMethod({
      sessionId: 'cs_setup_123',
      externalPaymentMethodId: 'pm_123',
      externalCustomerId: 'cus_123',
    });

    expect(stripe.paymentMethods.retrieveCalls).toEqual(['pm_123']);
    expect(stripe.paymentMethods.attachCalls).toEqual([]);
  });

  // BUG-385: the card-only invoice rules are pinned in their module's suite;
  // this pins the facade's wiring to them.
  it("sets a subscription's invoice payment methods to cards", async () => {
    const stripe = new FakeStripeCheckoutClient();
    const customer = stripe.seedCustomer({});
    stripe.seedSubscription({
      id: 'sub_123',
      customer,
      status: 'trialing',
      default_payment_method: null,
    });

    await createGateway(stripe).restrictSubscriptionInvoicesToCards({
      externalSubscriptionId: 'sub_123',
    });

    expect(stripe.subscriptions.updateCalls).toEqual([
      {
        subscriptionId: 'sub_123',
        params: { payment_settings: { payment_method_types: ['card'] } },
      },
    ]);
  });

  // DEBT-414 F19b: a card is saved only on the trial Stripe holds now.
  describe('readTrialCardSubscription', () => {
    const trialEnd = 1_800_000_420;
    const item = (id: string) => ({
      current_period_end: trialEnd,
      price: { id },
    });

    function read(subscription: Partial<SeededSubscription>) {
      const stripe = new FakeStripeCheckoutClient();
      stripe.seedSubscription({
        ...liveSubscription(),
        status: 'trialing',
        trial_end: trialEnd,
        items: { data: [item(TEST_PRICE_IDS.monthly)] },
        ...subscription,
      });
      return createGateway(stripe).readTrialCardSubscription({
        externalSubscriptionId: 'sub_123',
      });
    }

    it('reads a running trial, its exact end and its default card', async () => {
      await expect(read({ default_payment_method: 'pm_123' })).resolves.toEqual(
        {
          status: 'inTrial',
          plan: 'monthly',
          trialEndsAt: new Date(trialEnd * 1000),
          cancelAtPeriodEnd: false,
          externalDefaultPaymentMethodId: 'pm_123',
        },
      );
    });

    it.each([
      [[TEST_PRICE_IDS.annual], 'annual'],
      [['price_unrecognized'], null],
      [[TEST_PRICE_IDS.monthly, TEST_PRICE_IDS.annual], null],
    ] as const)(
      'identifies the current trial plan for prices %j',
      async (prices, plan) => {
        const items = { data: prices.map(item) };
        await expect(read({ items })).resolves.toMatchObject({ plan });
      },
    );

    it('reads a cancellation scheduled either way', async () => {
      await expect(read({ cancel_at_period_end: true })).resolves.toMatchObject(
        { cancelAtPeriodEnd: true, externalDefaultPaymentMethodId: null },
      );
      await expect(read({ cancel_at: trialEnd })).resolves.toMatchObject({
        cancelAtPeriodEnd: true,
      });
    });

    it('reads a paid subscription that never had a trial', async () => {
      await expect(
        read({ status: 'active', trial_end: null }),
      ).resolves.toMatchObject({ status: 'active', trialEndsAt: null });
    });

    it('refuses a status it does not know', async () => {
      await expect(read({ status: 'surprise' })).rejects.toMatchObject({
        code: 'STRIPE_ERROR',
        message: 'Stripe returned an unreadable trial Subscription',
      });
    });
  });

  describe('detachTrialPaymentMethod', () => {
    // The trial the Session added its card to, with the given default.
    function fakeTrial(input: {
      customer: string;
      defaultPaymentMethod: string | null;
      status?: string;
    }): FakeStripeCheckoutClient {
      const stripe = fakeWithPaymentMethod(input.customer);
      stripe.seedSubscription({
        ...liveSubscription(),
        customer: input.customer,
        status: input.status ?? 'trialing',
        default_payment_method: input.defaultPaymentMethod,
      });
      return stripe;
    }

    function detach(stripe: FakeStripeCheckoutClient, customer: string) {
      return createGateway(stripe).detachTrialPaymentMethod({
        sessionId: 'cs_setup_123',
        externalPaymentMethodId: 'pm_123',
        externalCustomerId: customer,
        externalSubscriptionId: 'sub_123',
      });
    }

    it('detaches a setup payment method with a Session-derived idempotency key', async () => {
      const stripe = fakeTrial({
        customer: 'cus_unverified',
        defaultPaymentMethod: null,
      });

      await detach(stripe, 'cus_unverified');

      expect(stripe.paymentMethods.detachCalls).toEqual([
        {
          paymentMethodId: 'pm_123',
          options: {
            idempotencyKey: 'trial_setup:cs_setup_123:detach_payment_method',
          },
        },
      ]);
    });

    it('does not detach a setup payment method owned by a different customer', async () => {
      const stripe = fakeTrial({
        customer: 'cus_other',
        defaultPaymentMethod: null,
      });

      await detach(stripe, 'cus_expected');

      expect(stripe.paymentMethods.detachCalls).toEqual([]);
    });

    // BUG-364: Stripe keeps a detached card as the Subscription's default.
    it('clears the Subscription default the card holds before detaching it', async () => {
      const stripe = fakeTrial({
        customer: 'cus_123',
        defaultPaymentMethod: 'pm_123',
      });

      await detach(stripe, 'cus_123');

      expect(stripe.subscriptions.updateCalls).toEqual([
        {
          subscriptionId: 'sub_123',
          params: { default_payment_method: '' },
          options: {
            idempotencyKey:
              'trial_setup:cs_setup_123:clear_subscription_default',
          },
        },
      ]);
      expect(stripe.paymentMethods.detachCalls).toHaveLength(1);
      await expect(
        stripe.subscriptions.retrieve('sub_123'),
      ).resolves.toMatchObject({ default_payment_method: null });
    });

    it('leaves a Subscription default held by another card', async () => {
      const stripe = fakeTrial({
        customer: 'cus_123',
        defaultPaymentMethod: 'pm_other',
      });

      await detach(stripe, 'cus_123');

      expect(stripe.subscriptions.updateCalls).toEqual([]);
      expect(stripe.paymentMethods.detachCalls).toHaveLength(1);
    });

    it('leaves a canceled Subscription unchanged and still detaches the card', async () => {
      const stripe = fakeTrial({
        customer: 'cus_123',
        defaultPaymentMethod: 'pm_123',
        status: 'canceled',
      });

      await detach(stripe, 'cus_123');

      expect(stripe.subscriptions.updateCalls).toEqual([]);
      expect(stripe.paymentMethods.detachCalls).toHaveLength(1);
    });
  });

  it('rejects an attachment response that is not bound to the verified customer', async () => {
    const stripe = fakeWithPaymentMethod(null);
    // Stripe binds an attach to the requested customer; this is a response it
    // could not send.
    stripe.setPaymentMethodAttachOverride((paymentMethod) => ({
      ...paymentMethod,
      customer: 'cus_other',
    }));

    await expect(
      createGateway(stripe).attachTrialPaymentMethod({
        sessionId: 'cs_setup_123',
        externalPaymentMethodId: 'pm_123',
        externalCustomerId: 'cus_123',
      }),
    ).rejects.toMatchObject({ code: 'STRIPE_ERROR' });
  });

  it('rejects a payment method already attached to another customer', async () => {
    const stripe = fakeWithPaymentMethod('cus_other');

    await expect(
      createGateway(stripe).attachTrialPaymentMethod({
        sessionId: 'cs_setup_123',
        externalPaymentMethodId: 'pm_123',
        externalCustomerId: 'cus_123',
      }),
    ).rejects.toMatchObject({ code: 'STRIPE_ERROR' });
    expect(stripe.paymentMethods.attachCalls).toEqual([]);
  });

  // Customer, Checkout and portal behavior is pinned at the adapter level, on
  // the fake, in stripe/stripe-customers.test.ts, the stripe-checkout-sessions
  // suites and stripe/stripe-portal.test.ts. These cases pin only what the
  // facade decides: which caller options reach each adapter, the price ids,
  // and which secret signs setup-Session state.
  it("creates a Stripe customer with the caller's idempotency key", async () => {
    const stripe = new FakeStripeCheckoutClient();
    const create = vi
      .spyOn(stripe.customers, 'create')
      .mockResolvedValue({ id: 'cus_123' });

    await expect(
      createGateway(stripe).createCustomer(
        {
          userId: appUserId,
          clerkUserId: 'clerk_1',
          email: 'user@example.com',
        },
        { idempotencyKey: 'caller_customer_key' },
      ),
    ).resolves.toEqual({ externalCustomerId: 'cus_123' });

    expect(stripe.customers.searchCalls).toEqual([
      { query: `metadata['user_id']:'${appUserId}'`, limit: 2 },
    ]);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'user@example.com' }),
      { idempotencyKey: 'caller_customer_key' },
    );
  });

  it('uses a deterministic checkout idempotency key regardless of provided options', async () => {
    const stripe = new FakeStripeCheckoutClient();

    await expect(
      createGateway(stripe).createCheckoutSession(
        {
          userId: appUserId,
          externalCustomerId: 'cus_123',
          ...createTestRenewalTerms('monthly'),
          successUrl: 'https://app/success',
          cancelUrl: 'https://app/cancel',
        },
        { idempotencyKey: 'checkout_idem_custom_1' },
      ),
    ).resolves.toEqual({ url: 'https://checkout.stripe.test/cs_fake_1' });

    expect(stripe.createCalls).toEqual([
      {
        params: expect.objectContaining({
          mode: 'subscription',
          customer: 'cus_123',
          line_items: [{ price: TEST_PRICE_IDS.monthly, quantity: 1 }],
          allow_promotion_codes: false,
          billing_address_collection: 'auto',
          success_url: 'https://app/success',
          cancel_url: 'https://app/cancel',
          client_reference_id: appUserId,
          subscription_data: {
            metadata: { user_id: appUserId },
          },
        }),
        options: expect.objectContaining({
          idempotencyKey: `checkout_session:${appUserId}:monthly`,
        }),
      },
    ]);
  });

  it('creates the trial payment-method setup Session through the customer-less setup seam', async () => {
    const stripe = new FakeStripeCheckoutClient();
    const consentStateSecret = 'dedicated-consent-state-secret-32-bytes';
    const gateway = createGateway(stripe, { consentStateSecret });

    await expect(
      gateway.createTrialPaymentMethodSetupSession({
        userId: appUserId,
        email: 'learner@example.com',
        externalCustomerId: 'cus_123',
        externalSubscriptionId: 'sub_123',
        plan: 'monthly',
        amountCents: 2900,
        currency: 'usd',
        frequency: 'month',
        trialEndsAt: new Date('2026-08-13T12:00:00Z'),
        disclosureVersion: '2026-08-05',
        termsVersion: '2026-08-05',
        termsHash: 'terms-hash',
        disclosureSnapshot: 'Exact disclosure.',
        cancellationMethod:
          'Billing page in the app or support@addictionboards.com',
        successUrl: 'https://app/success',
        cancelUrl: 'https://app/cancel',
      }),
    ).resolves.toEqual({
      sessionId: 'cs_fake_1',
      url: 'https://checkout.stripe.test/cs_fake_1',
    });

    const params = stripe.createCalls[0]?.params;
    expect(params).toEqual(
      expect.objectContaining({
        mode: 'setup',
        currency: 'usd',
        consent_collection: { terms_of_service: 'required' },
      }),
    );
    expect(params).not.toHaveProperty('customer');
    expect(stripe.retrieveCalls).toContain('cs_fake_1');
    const metadata = params?.metadata;
    if (!metadata) throw new Error('Expected signed setup metadata');
    const { consent_state_signature: signature, ...signedMetadata } = metadata;
    expect(
      isValidStripeConsentStateSignature(
        signedMetadata,
        signature ?? '',
        consentStateSecret,
      ),
    ).toBe(true);
    expect(
      isValidStripeConsentStateSignature(
        signedMetadata,
        signature ?? '',
        TEST_WEBHOOK_SECRET,
      ),
    ).toBe(false);
  });

  it("creates a billing portal session with the caller's idempotency key", async () => {
    const stripe = new FakeStripeCheckoutClient();
    const paid = stripe.portalConfigurations.seed({
      metadata: {
        app_portal_profile: 'paid',
        app_portal_version: PORTAL_CONFIGURATION_VERSION,
      },
      paymentMethodConfiguration: stripe.paymentMethodConfigurations.seed({
        name: CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_NAME,
        methodsOn: ['card'],
      }),
    });
    const create = vi.spyOn(stripe.billingPortal.sessions, 'create');

    await expect(
      createGateway(stripe).createPortalSession(
        {
          externalCustomerId: 'cus_123',
          returnUrl: 'https://app/return',
          profile: 'paid',
        },
        { idempotencyKey: 'caller_portal_key' },
      ),
    ).resolves.toEqual({ url: 'https://billing.stripe.test/session' });

    expect(create).toHaveBeenCalledWith(
      {
        customer: 'cus_123',
        return_url: 'https://app/return',
        configuration: paid,
      },
      { idempotencyKey: 'caller_portal_key' },
    );
  });

  // Webhook normalization is pinned at the adapter level, on the fake, in
  // stripe/stripe-webhook-processor.test.ts. These cases pin only what the
  // facade forwards to it: the webhook secret, price ids, logger, consent-state
  // secret and E2E owner.
  it('verifies webhook signatures with the configured secret and normalizes subscription events', async () => {
    const event = loadJsonFixture<
      StripeWebhookEventFixture<{ id: string; [key: string]: unknown }>
    >('stripe/customer.subscription.updated.json');
    const stripe = new FakeStripeCheckoutClient();
    stripe.setWebhookEvent({
      ...event,
      data: { object: withSubscriptionUserId(event.data.object) },
    });
    stripe.seedSubscription(liveSubscription());

    await expect(
      createGateway(stripe).processWebhookEvent('raw_body', 'sig_1'),
    ).resolves.toEqual({
      eventId: 'evt_1',
      occurredAt: new Date(1_700_000_000 * 1000),
      type: 'customer.subscription.updated',
      subscriptionUpdate: {
        userId: appUserId,
        externalCustomerId: 'cus_123',
        externalSubscriptionId: 'sub_123',
        plan: 'monthly',
        status: 'active',
        currentPeriodEnd: new Date(1_700_000_000 * 1000),
        cancelAtPeriodEnd: false,
        startedAt: new Date(1_696_000_000 * 1000),
        billingCycleAnchor: new Date(1_696_604_800 * 1000),
      },
    });
    expect(stripe.webhookCalls).toEqual([
      { rawBody: 'raw_body', signature: 'sig_1', secret: 'whsec_1' },
    ]);
    expect(stripe.subscriptions.retrieveCalls).toEqual(['sub_123']);
  });

  it("forwards the next endpoint's webhook secret during an endpoint migration", async () => {
    // No event is injected, so the fake's verification throws for each secret.
    const stripe = new FakeStripeCheckoutClient();

    await expect(
      createGateway(stripe, {
        nextWebhookSecret: 'whsec_next',
      }).processWebhookEvent('raw_body', 'sig_1'),
    ).rejects.toMatchObject({ code: 'INVALID_WEBHOOK_SIGNATURE' });

    expect(stripe.webhookCalls.map((call) => call.secret)).toEqual([
      TEST_WEBHOOK_SECRET,
      'whsec_next',
    ]);
  });

  // BUG-325: anyone can send a bad signature, so it is a warning.
  it('warns when webhook verification fails', async () => {
    // No event is injected, so the fake's verification throws.
    const stripe = new FakeStripeCheckoutClient();
    const logger = new FakeLogger();

    await expect(
      createGateway(stripe, { logger }).processWebhookEvent(
        'raw_body',
        'sig_1',
      ),
    ).rejects.toMatchObject({ code: 'INVALID_WEBHOOK_SIGNATURE' });

    expect(logger.warnCalls).toContainEqual({
      context: { error: { name: 'Error' }, reason: 'other' },
      msg: 'Webhook signature verification failed',
    });
    expect(logger.errorCalls).toEqual([]);
  });

  it('forwards the consent-state secret to webhook processing', async () => {
    const consentStateSecret = 'consent-state-secret-at-least-32-bytes';
    const metadata = {
      consent_user_id: appUserId,
      consent_customer_id: 'cus_123',
      consent_subscription_id: 'sub_123',
      consent_plan: 'monthly',
      consent_amount_cents: '2900',
      consent_currency: 'usd',
      consent_frequency: 'month',
      consent_trial_ends_at: '2026-08-13T12:00:00.000Z',
      consent_disclosure_version: '2026-08-05',
      consent_terms_version: '2026-08-05',
      consent_terms_hash: 'terms-hash',
    };
    const stripe = new FakeStripeCheckoutClient();
    stripe.setWebhookEvent({
      id: 'evt_setup_expired',
      type: 'checkout.session.expired',
      created: 1_775_649_600,
      data: {
        object: {
          id: 'cs_setup_123',
          mode: 'setup',
          metadata: {
            ...metadata,
            consent_state_signature: createStripeConsentStateSignature(
              metadata,
              consentStateSecret,
            ),
          },
        },
      },
    });

    await expect(
      createGateway(stripe, { consentStateSecret }).processWebhookEvent(
        'raw_body',
        'sig_1',
      ),
    ).resolves.toMatchObject({
      eventId: 'evt_setup_expired',
      trialPaymentMethodSetupExpiration: {
        sessionId: 'cs_setup_123',
        userId: appUserId,
      },
    });
  });

  it('forwards the E2E owner to webhook processing', async () => {
    const stripe = new FakeStripeCheckoutClient();
    stripe.setWebhookEvent({
      id: 'evt_foreign_owner',
      type: 'customer.subscription.updated',
      data: { object: liveSubscription() },
    });
    stripe.seedSubscription(
      liveSubscription({ user_id: appUserId, e2e_owner: 'github-ci' }),
    );

    await expect(
      createGateway(stripe, {
        webhookE2EOwner: 'vercel-dev-preview',
      }).processWebhookEvent('raw_body', 'sig_1'),
    ).rejects.toMatchObject({
      code: 'STRIPE_ERROR',
      fieldErrors: {
        [STRIPE_SUBSCRIPTION_METADATA_E2E_OWNER_FIELD]: ['mismatch'],
      },
    });
  });
});
