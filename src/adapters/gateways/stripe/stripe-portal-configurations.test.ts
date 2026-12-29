import { describe, expect, it, vi } from 'vitest';
import { FakeLogger } from '@/src/application/test-helpers/fakes';
import { CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_NAME } from './stripe-payment-method-configurations';
import {
  PORTAL_CONFIGURATION_VERSION,
  portalConfigurationParams,
  resolvePortalConfigurationId,
} from './stripe-portal-configurations';
import { FakeStripeCheckoutClient } from './test-helpers/fake-stripe-checkout-client';

function appMetadata(profile: 'trial' | 'paid', version = '2026-11-28') {
  return { app_portal_profile: profile, app_portal_version: version };
}

function seedCardsOnly(stripe: FakeStripeCheckoutClient): string {
  return stripe.paymentMethodConfigurations.seed({
    name: CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_NAME,
    methodsOn: ['card', 'apple_pay', 'google_pay'],
  });
}

function resolve(stripe: FakeStripeCheckoutClient, profile: 'trial' | 'paid') {
  return resolvePortalConfigurationId({
    stripe,
    profile,
    logger: new FakeLogger(),
  });
}

describe('portalConfigurationParams', () => {
  // A change here must bump PORTAL_CONFIGURATION_VERSION, so the adapter
  // creates a new configuration instead of reusing one with other features.
  // BUG-385 bumped it: the paid profile names the card-only payment-method
  // configuration, so a paying customer can add only a card.
  it('pins both profiles to version 2026-11-28', () => {
    expect(PORTAL_CONFIGURATION_VERSION).toBe('2026-11-28');
    const shared = {
      customer_update: {
        enabled: true,
        allowed_updates: ['name', 'email', 'address', 'phone'],
      },
      invoice_history: { enabled: true },
      subscription_cancel: {
        enabled: true,
        mode: 'at_period_end',
        proration_behavior: 'none',
        cancellation_reason: {
          enabled: true,
          options: ['too_expensive', 'switched_service', 'unused', 'other'],
        },
      },
      subscription_update: { enabled: false },
    };

    expect(portalConfigurationParams({ profile: 'trial' })).toEqual({
      features: { ...shared, payment_method_update: { enabled: false } },
      metadata: appMetadata('trial'),
    });
    expect(
      portalConfigurationParams({
        profile: 'paid',
        paymentMethodConfigurationId: 'pmc_cards',
      }),
    ).toEqual({
      features: {
        ...shared,
        payment_method_update: {
          enabled: true,
          payment_method_configuration: 'pmc_cards',
        },
      },
      metadata: appMetadata('paid'),
    });
    expect(
      portalConfigurationParams({
        profile: 'paid',
        paymentMethodConfigurationId: null,
      }),
    ).toEqual({
      features: { ...shared, payment_method_update: { enabled: false } },
      metadata: appMetadata('paid'),
    });
  });
});

describe('resolvePortalConfigurationId', () => {
  it('creates the profile configuration under a fresh versioned key when none exists', async () => {
    const stripe = new FakeStripeCheckoutClient();

    const id = await resolve(stripe, 'trial');

    expect(stripe.portalConfigurations.createCalls).toEqual([
      {
        params: portalConfigurationParams({ profile: 'trial' }),
        options: {
          idempotencyKey: expect.stringMatching(
            /^portal_configuration:trial:2026-11-28:[0-9a-f-]{36}$/,
          ),
        },
      },
    ]);
    const [created] = (
      await stripe.billingPortal.configurations.list({
        active: true,
        limit: 100,
      })
    ).data;
    expect(created?.id).toBe(id);
    expect(created?.features.payment_method_update.enabled).toBe(false);
    expect(stripe.paymentMethodConfigurations.listCalls).toEqual([]);
  });

  it('names the card-only payment-method configuration in the paid configuration it creates', async () => {
    const stripe = new FakeStripeCheckoutClient();

    const id = await resolve(stripe, 'paid');

    expect(stripe.paymentMethodConfigurations.createCalls).toHaveLength(1);
    expect(stripe.portalConfigurations.createCalls).toEqual([
      expect.objectContaining({
        params: portalConfigurationParams({
          profile: 'paid',
          paymentMethodConfigurationId: 'pmc_fake_1',
        }),
      }),
    ]);
    const [created] = (
      await stripe.billingPortal.configurations.list({
        active: true,
        limit: 100,
      })
    ).data;
    expect(created?.id).toBe(id);
    expect(created?.features.payment_method_update).toEqual({
      enabled: true,
      payment_method_configuration: 'pmc_fake_1',
    });
  });

  // A paying customer must still reach cancel when the card-only
  // configuration cannot be had: the paid portal then goes without
  // payment-method updates, and failed payments still use Stripe's hosted
  // page (BUG-384).
  it('opens the paid profile without payment-method updates when its payment-method configuration offers other methods', async () => {
    const stripe = new FakeStripeCheckoutClient();
    stripe.paymentMethodConfigurations.seed({
      name: CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_NAME,
      methodsOn: ['card', 'cashapp'],
    });

    const id = await resolve(stripe, 'paid');

    expect(stripe.portalConfigurations.createCalls).toEqual([
      expect.objectContaining({
        params: portalConfigurationParams({
          profile: 'paid',
          paymentMethodConfigurationId: null,
        }),
      }),
    ]);
    const [created] = (
      await stripe.billingPortal.configurations.list({
        active: true,
        limit: 100,
      })
    ).data;
    expect(created?.id).toBe(id);
    expect(created?.features.payment_method_update.enabled).toBe(false);
  });

  it('opens the paid profile without payment-method updates when Stripe cannot list payment-method configurations', async () => {
    const stripe = new FakeStripeCheckoutClient();
    vi.spyOn(stripe.paymentMethodConfigurations, 'list').mockRejectedValue(
      Object.assign(new Error('This API key cannot read this resource'), {
        type: 'StripePermissionError',
        statusCode: 403,
      }),
    );
    const logger = new FakeLogger();

    await resolvePortalConfigurationId({ stripe, profile: 'paid', logger });

    expect(stripe.portalConfigurations.createCalls).toEqual([
      expect.objectContaining({
        params: portalConfigurationParams({
          profile: 'paid',
          paymentMethodConfigurationId: null,
        }),
      }),
    ]);
    expect(logger.errorCalls).toEqual([
      expect.objectContaining({
        msg: 'Could not resolve the card-only payment-method configuration; the paid portal goes without payment-method updates',
      }),
    ]);
  });

  // A failure that is not the account's lasting refusal (a dropped
  // connection, a conflict, a rate limit, a Stripe outage) fails the portal
  // as before;
  // falling back would only add noise before the portal's own call fails.
  it('fails as before when Stripe cannot be reached for payment-method configurations', async () => {
    const stripe = new FakeStripeCheckoutClient();
    const unreachable = Object.assign(new Error('socket hang up'), {
      type: 'StripeConnectionError',
    });
    vi.spyOn(stripe.paymentMethodConfigurations, 'list').mockRejectedValue(
      unreachable,
    );
    const logger = new FakeLogger();

    await expect(
      resolvePortalConfigurationId({ stripe, profile: 'paid', logger }),
    ).rejects.toBe(unreachable);

    expect(stripe.portalConfigurations.createCalls).toEqual([]);
    expect(logger.errorCalls).toEqual([]);
  });

  it('leaves the fallback configuration once its card-only payment-method configuration exists', async () => {
    const stripe = new FakeStripeCheckoutClient();
    stripe.portalConfigurations.seed({
      metadata: appMetadata('paid'),
      paymentMethodUpdate: false,
    });
    const cardsOnly = seedCardsOnly(stripe);

    const id = await resolve(stripe, 'paid');

    expect(id).toBe('bpc_fake_2');
    expect(stripe.portalConfigurations.createCalls).toEqual([
      expect.objectContaining({
        params: portalConfigurationParams({
          profile: 'paid',
          paymentMethodConfigurationId: cardsOnly,
        }),
      }),
    ]);
  });

  it('ignores a paid configuration that names another payment-method configuration, or none', async () => {
    const stripe = new FakeStripeCheckoutClient();
    const cardsOnly = seedCardsOnly(stripe);
    stripe.portalConfigurations.seed({
      metadata: appMetadata('paid'),
      paymentMethodConfiguration: 'pmc_other',
    });
    stripe.portalConfigurations.seed({ metadata: appMetadata('paid') });

    const id = await resolve(stripe, 'paid');

    expect(id).toBe('bpc_fake_3');
    expect(stripe.portalConfigurations.createCalls).toEqual([
      expect.objectContaining({
        params: portalConfigurationParams({
          profile: 'paid',
          paymentMethodConfigurationId: cardsOnly,
        }),
      }),
    ]);
  });

  it('reuses the active configuration for the profile and version', async () => {
    const stripe = new FakeStripeCheckoutClient();
    const trial = stripe.portalConfigurations.seed({
      metadata: appMetadata('trial'),
      paymentMethodUpdate: false,
    });
    const paid = stripe.portalConfigurations.seed({
      metadata: appMetadata('paid'),
      paymentMethodConfiguration: seedCardsOnly(stripe),
    });

    await expect(resolve(stripe, 'trial')).resolves.toBe(trial);
    await expect(resolve(stripe, 'paid')).resolves.toBe(paid);
    expect(stripe.portalConfigurations.createCalls).toEqual([]);
  });

  it.each([
    ['immediate cancellation', { subscriptionCancel: { mode: 'immediately' } }],
    ['no cancellation', { subscriptionCancel: { enabled: false } }],
    [
      'proration',
      { subscriptionCancel: { proration_behavior: 'create_prorations' } },
    ],
    [
      'no reason collection',
      { subscriptionCancel: { cancellation_reason: { enabled: false } } },
    ],
    ['trial card updates', { paymentMethodUpdate: true }],
    ['plan changes', { subscriptionUpdate: true }],
  ] as const)(
    'refuses a matching trial configuration with %s',
    async (_, overrides) => {
      const stripe = new FakeStripeCheckoutClient();
      stripe.portalConfigurations.seed({
        metadata: appMetadata('trial'),
        paymentMethodUpdate: false,
        ...overrides,
      });
      await expect(resolve(stripe, 'trial')).rejects.toMatchObject({
        code: 'STRIPE_ERROR',
        message:
          'Stripe billing portal features do not match the subscription profile',
      });
      expect(stripe.portalConfigurations.createCalls).toHaveLength(0);
    },
  );

  it('refuses immediate cancellation on the paid profile even with the correct card settings', async () => {
    const stripe = new FakeStripeCheckoutClient();
    stripe.portalConfigurations.seed({
      metadata: appMetadata('paid'),
      paymentMethodConfiguration: seedCardsOnly(stripe),
      subscriptionCancel: { mode: 'immediately' },
    });
    await expect(resolve(stripe, 'paid')).rejects.toMatchObject({
      code: 'STRIPE_ERROR',
    });
    expect(stripe.portalConfigurations.createCalls).toHaveLength(0);
  });

  it('checks the configuration Stripe returns on creation too', async () => {
    const stripe = new FakeStripeCheckoutClient();
    const configs = stripe.billingPortal.configurations;
    const create = configs.create.bind(configs);
    vi.spyOn(configs, 'create').mockImplementationOnce(
      async (params, options) => {
        const result = await create(params, options);
        result.features.payment_method_update.enabled = true;
        return result;
      },
    );
    await expect(resolve(stripe, 'trial')).rejects.toMatchObject({
      code: 'STRIPE_ERROR',
    });
  });

  it('ignores inactive, other-version and unmarked configurations', async () => {
    const stripe = new FakeStripeCheckoutClient();
    stripe.portalConfigurations.seed({
      active: false,
      metadata: appMetadata('trial'),
    });
    stripe.portalConfigurations.seed({
      metadata: appMetadata('trial', '2026-01-01'),
    });
    stripe.portalConfigurations.seed();

    const id = await resolve(stripe, 'trial');

    expect(stripe.portalConfigurations.createCalls).toHaveLength(1);
    expect(id).toBe('bpc_fake_4');
  });

  it('pages through every active configuration before creating one', async () => {
    const stripe = new FakeStripeCheckoutClient();
    const wanted = stripe.portalConfigurations.seed({
      metadata: appMetadata('paid'),
      paymentMethodConfiguration: seedCardsOnly(stripe),
    });
    for (let index = 0; index < 100; index += 1) {
      stripe.portalConfigurations.seed();
    }

    await expect(resolve(stripe, 'paid')).resolves.toBe(wanted);
    expect(stripe.portalConfigurations.listCalls).toHaveLength(2);
    expect(stripe.portalConfigurations.createCalls).toEqual([]);
  });

  // #1175 review: a fixed key would replay the saved response of a
  // configuration deactivated since, which reports it as still active.
  it('creates a new configuration after the one it created was deactivated', async () => {
    const stripe = new FakeStripeCheckoutClient();
    const first = await resolve(stripe, 'paid');
    stripe.portalConfigurations.deactivate(first);

    const second = await resolve(stripe, 'paid');

    expect(second).not.toBe(first);
    const active = await stripe.billingPortal.configurations.list({
      active: true,
      limit: 100,
    });
    expect(active.data.map(({ id }) => id)).toEqual([second]);
  });

  it('reuses one key across the retries of a creation', async () => {
    const stripe = new FakeStripeCheckoutClient();
    const create = vi
      .spyOn(stripe.billingPortal.configurations, 'create')
      .mockRejectedValueOnce(
        Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }),
      );

    const logger = new FakeLogger();
    await resolvePortalConfigurationId({ stripe, profile: 'trial', logger });
    expect(logger.warnCalls).toMatchObject([
      { context: { operation: 'billingPortal.configurations.create' } },
    ]);

    const keys = create.mock.calls.map(
      ([, options]) => options?.idempotencyKey,
    );
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
  });

  it('picks the oldest match when concurrent first requests created two', async () => {
    let nowMs = Date.UTC(2026, 8, 28, 3, 0, 0);
    const stripe = new FakeStripeCheckoutClient(() => nowMs);
    const cardsOnly = seedCardsOnly(stripe);
    const older = stripe.portalConfigurations.seed({
      metadata: appMetadata('paid'),
      paymentMethodConfiguration: cardsOnly,
    });
    nowMs += 1_000;
    stripe.portalConfigurations.seed({
      metadata: appMetadata('paid'),
      paymentMethodConfiguration: cardsOnly,
    });

    await expect(resolve(stripe, 'paid')).resolves.toBe(older);
  });
});
