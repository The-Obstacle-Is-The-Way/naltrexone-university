import { describe, expect, it, vi } from 'vitest';
import { FakeLogger } from '@/src/application/test-helpers/fakes';
import { CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_NAME } from './stripe-payment-method-configurations';
import { createStripePortalSession } from './stripe-portal';
import { PORTAL_CONFIGURATION_VERSION } from './stripe-portal-configurations';
import { FakeStripeCheckoutClient } from './test-helpers/fake-stripe-checkout-client';

describe('createStripePortalSession', () => {
  it('retries transient failures even when idempotency key is omitted', async () => {
    const stripe = new FakeStripeCheckoutClient();
    const create = vi
      .spyOn(stripe.billingPortal.sessions, 'create')
      .mockRejectedValueOnce(
        Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }),
      );

    await expect(
      createStripePortalSession({
        stripe,
        input: {
          externalCustomerId: 'cus_123',
          returnUrl: 'https://app.test/app/billing',
          profile: 'paid',
        },
        logger: new FakeLogger(),
      }),
    ).resolves.toEqual({ url: 'https://billing.stripe.test/session' });

    expect(create).toHaveBeenCalledTimes(2);
  });

  it.each(['trial', 'paid'] as const)(
    'sends a subscription_cancel deep link for a %s without sharing a management or repeat key',
    async (profile) => {
      const stripe = new FakeStripeCheckoutClient();
      const create = vi.spyOn(stripe.billingPortal.sessions, 'create');
      const request = {
        stripe,
        input: {
          externalCustomerId: 'cus_123',
          returnUrl: 'https://app.test/app/billing',
          profile,
        },
        options: { idempotencyKey: crypto.randomUUID() },
        logger: new FakeLogger(),
      };
      const review = {
        ...request,
        input: { ...request.input, cancelSubscriptionId: 'sub_current' },
      };

      await createStripePortalSession(request);
      await createStripePortalSession(review);
      await createStripePortalSession(review);
      expect(create).toHaveBeenCalledTimes(3);
      const [management, ...reviews] = create.mock.calls;
      if (!management) throw new Error('Missing management request');
      expect(management[0]).not.toHaveProperty('flow_data');
      expect(management[1]).toEqual(request.options);
      const expectedParams = {
        customer: 'cus_123',
        configuration: management[0].configuration,
        return_url: request.input.returnUrl,
        flow_data: {
          type: 'subscription_cancel',
          subscription_cancel: { subscription: 'sub_current' },
        },
      };
      for (const [params, options] of reviews) {
        expect(params).toStrictEqual(expectedParams);
        expect(options?.idempotencyKey).toMatch(
          /^portal_cancel:[0-9a-f-]{36}$/,
        );
      }
      expect(
        new Set(create.mock.calls.map(([, options]) => options?.idempotencyKey))
          .size,
      ).toBe(3);
    },
  );

  it('uses one Stripe key across transient retries of a cancellation review', async () => {
    const stripe = new FakeStripeCheckoutClient();
    const create = vi
      .spyOn(stripe.billingPortal.sessions, 'create')
      .mockRejectedValueOnce(
        Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }),
      );
    const logger = new FakeLogger();
    await createStripePortalSession({
      stripe,
      input: {
        profile: 'trial',
        externalCustomerId: 'cus_123',
        cancelSubscriptionId: 'sub_current',
        returnUrl: 'https://app.test/app/billing',
      },
      logger,
    });
    expect(logger.warnCalls).toMatchObject([
      { context: { operation: 'billingPortal.sessions.create' } },
    ]);
    const keys = create.mock.calls.map(
      ([, options]) => options?.idempotencyKey,
    );
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(/^portal_cancel:/);
    expect(keys[1]).toBe(keys[0]);
  });

  it('refuses a cancellation review that has no destination URL', async () => {
    const stripe = new FakeStripeCheckoutClient();
    // A malformed response, outside Stripe's normal contract.
    vi.spyOn(stripe.billingPortal.sessions, 'create').mockResolvedValueOnce({
      url: null,
    });
    await expect(
      createStripePortalSession({
        stripe,
        input: {
          profile: 'trial',
          externalCustomerId: 'cus_123',
          cancelSubscriptionId: 'sub_current',
          returnUrl: 'https://app.test/app/billing',
        },
        logger: new FakeLogger(),
      }),
    ).rejects.toMatchObject({
      code: 'STRIPE_ERROR',
      message: 'Stripe Billing Portal Session URL is missing',
    });
  });

  it('forwards idempotencyKey when provided', async () => {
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
      createStripePortalSession({
        stripe,
        input: {
          externalCustomerId: 'cus_123',
          returnUrl: 'https://app.test/app/billing',
          profile: 'paid',
        },
        options: {
          idempotencyKey: 'idem_123',
        },
        logger: new FakeLogger(),
      }),
    ).resolves.toEqual({ url: 'https://billing.stripe.test/session' });

    expect(create).toHaveBeenCalledWith(
      {
        customer: 'cus_123',
        return_url: 'https://app.test/app/billing',
        configuration: paid,
      },
      { idempotencyKey: 'idem_123' },
    );
  });

  // DEBT-414 F05: a trial's session uses the configuration without
  // payment-method updates, never the Dashboard's default.
  it("opens a trial's session with the trial configuration", async () => {
    const stripe = new FakeStripeCheckoutClient();
    stripe.portalConfigurations.seed({
      metadata: {
        app_portal_profile: 'paid',
        app_portal_version: PORTAL_CONFIGURATION_VERSION,
      },
    });
    const create = vi.spyOn(stripe.billingPortal.sessions, 'create');

    await createStripePortalSession({
      stripe,
      input: {
        externalCustomerId: 'cus_123',
        returnUrl: 'https://app.test/app/billing',
        profile: 'trial',
      },
      logger: new FakeLogger(),
    });

    const [created] = (
      await stripe.billingPortal.configurations.list({
        active: true,
        limit: 100,
      })
    ).data.filter(
      (configuration) => configuration.metadata?.app_portal_profile === 'trial',
    );
    expect(created?.features.payment_method_update.enabled).toBe(false);
    expect(create).toHaveBeenCalledWith({
      customer: 'cus_123',
      return_url: 'https://app.test/app/billing',
      configuration: created?.id,
    });
  });
});
