import { describe, expect, it } from 'vitest';
import { FakeLogger } from '@/src/application/test-helpers/fakes';
import {
  CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_NAME,
  CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_PARAMS,
  resolveCardOnlyPaymentMethodConfigurationId,
} from './stripe-payment-method-configurations';
import { FakeStripeCheckoutClient } from './test-helpers/fake-stripe-checkout-client';

const CARDS_AND_WALLETS = ['card', 'apple_pay', 'google_pay'] as const;

function resolve(stripe: FakeStripeCheckoutClient, logger = new FakeLogger()) {
  return resolveCardOnlyPaymentMethodConfigurationId({ stripe, logger });
}

function seedOwn(
  stripe: FakeStripeCheckoutClient,
  methodsOn: readonly string[] = CARDS_AND_WALLETS,
): string {
  return stripe.paymentMethodConfigurations.seed({
    name: CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_NAME,
    methodsOn,
  });
}

// BUG-385: the paid portal offers only cards, card wallets included, as
// Checkout's `['card']` allow-list does. A payment-method configuration
// carries no metadata, so the adapter finds its own by its versioned name.
describe('resolveCardOnlyPaymentMethodConfigurationId', () => {
  it('names its configuration by version 2026-11-28 and turns on cards and card wallets only', () => {
    expect(CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_NAME).toBe(
      'app_portal_cards_only:2026-11-28',
    );
    expect(CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_PARAMS).toEqual({
      name: 'app_portal_cards_only:2026-11-28',
      card: { display_preference: { preference: 'on' } },
      apple_pay: { display_preference: { preference: 'on' } },
      google_pay: { display_preference: { preference: 'on' } },
    });
  });

  it('creates its configuration under a fresh versioned key when none has its name', async () => {
    const stripe = new FakeStripeCheckoutClient();

    const id = await resolve(stripe);

    const [call] = stripe.paymentMethodConfigurations.createCalls;
    expect(call?.params).toEqual(CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_PARAMS);
    expect(call?.options?.idempotencyKey).toMatch(
      /^payment_method_configuration:cards_only:2026-11-28:[0-9a-f-]{36}$/,
    );
    expect(id).toBe('pmc_fake_1');
  });

  it.each([
    ['cards and card wallets', CARDS_AND_WALLETS],
    ['cards alone', ['card']],
  ] as const)(
    'reuses an active configuration with its name that offers %s',
    async (_label, methodsOn) => {
      const stripe = new FakeStripeCheckoutClient();
      const existing = seedOwn(stripe, methodsOn);

      await expect(resolve(stripe)).resolves.toBe(existing);

      expect(stripe.paymentMethodConfigurations.createCalls).toEqual([]);
    },
  );

  it('ignores an inactive configuration with its name and one with another name', async () => {
    const stripe = new FakeStripeCheckoutClient();
    const configurations = stripe.paymentMethodConfigurations;
    configurations.seed({
      name: CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_NAME,
      methodsOn: CARDS_AND_WALLETS,
      active: false,
    });
    configurations.seed({ name: 'Default', methodsOn: ['card'] });

    await expect(resolve(stripe)).resolves.toBe('pmc_fake_3');

    expect(configurations.createCalls).toHaveLength(1);
  });

  // A configuration with its name that offers more, after a Dashboard edit or
  // because Stripe turned on more at creation, is never used, and no second
  // one is created beside it: the paid portal goes without payment-method
  // updates until someone looks.
  it.each([
    ['more than cards', ['card', 'cashapp']],
    ['no cards', ['apple_pay']],
    ['nothing', []],
  ] as const)(
    'falls back, without creating another, when its configuration offers %s',
    async (_label, methodsOn) => {
      const stripe = new FakeStripeCheckoutClient();
      const logger = new FakeLogger();
      const own = seedOwn(stripe, methodsOn);

      await expect(resolve(stripe, logger)).resolves.toBeNull();

      expect(stripe.paymentMethodConfigurations.createCalls).toEqual([]);
      expect(logger.errorCalls).toEqual([
        expect.objectContaining({
          msg: 'The card-only payment-method configuration offers other methods; the paid portal goes without payment-method updates',
          context: expect.objectContaining({
            paymentMethodConfigurationIds: [own],
          }),
        }),
      ]);
    },
  );

  it('falls back when Stripe turned on more than cards in the configuration it created', async () => {
    const stripe = new FakeStripeCheckoutClient();
    stripe.paymentMethodConfigurations.setMethodsOnAtCreation(['link']);
    const logger = new FakeLogger();

    await expect(resolve(stripe, logger)).resolves.toBeNull();

    expect(stripe.paymentMethodConfigurations.createCalls).toHaveLength(1);
    expect(logger.errorCalls).toEqual([
      expect.objectContaining({
        msg: 'The card-only payment-method configuration offers other methods; the paid portal goes without payment-method updates',
        context: expect.objectContaining({
          paymentMethodConfigurationIds: ['pmc_fake_1'],
        }),
      }),
    ]);
  });

  it('pages through every active configuration before creating one', async () => {
    const stripe = new FakeStripeCheckoutClient();
    const configurations = stripe.paymentMethodConfigurations;
    const existing = seedOwn(stripe);
    for (let index = 0; index < 100; index += 1) {
      configurations.seed({ name: `other_${index}`, methodsOn: ['card'] });
    }

    await expect(resolve(stripe)).resolves.toBe(existing);

    expect(configurations.listCalls).toEqual([
      { active: true, limit: 100 },
      { active: true, limit: 100, starting_after: 'pmc_fake_2' },
    ]);
    expect(configurations.createCalls).toEqual([]);
  });

  // The fake lists newest first, so the first match listed is the newer one.
  it('picks the smallest id when concurrent first requests created two', async () => {
    const stripe = new FakeStripeCheckoutClient();
    stripe.paymentMethodConfigurations.seed({
      name: 'Default',
      methodsOn: ['card'],
    });
    const first = seedOwn(stripe);
    seedOwn(stripe);

    await expect(resolve(stripe)).resolves.toBe(first);
  });
});
