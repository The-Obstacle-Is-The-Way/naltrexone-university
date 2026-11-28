import { describe, expect, it } from 'vitest';
import { FakeLogger } from '@/src/application/test-helpers/fakes';
import {
  CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_NAME,
  resolveCardOnlyPaymentMethodConfigurationId,
} from './stripe-payment-method-configurations';
import { FakeStripeCheckoutClient } from './test-helpers/fake-stripe-checkout-client';

function resolve(stripe: FakeStripeCheckoutClient) {
  return resolveCardOnlyPaymentMethodConfigurationId({
    stripe,
    logger: new FakeLogger(),
  });
}

// BUG-385: the paid portal offers only cards. A payment-method configuration
// carries no metadata, so the adapter finds its own by its versioned name and
// uses one only while cards are the only method on.
describe('resolveCardOnlyPaymentMethodConfigurationId', () => {
  it('names its configuration by version 2026-11-28', () => {
    expect(CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_NAME).toBe(
      'app_portal_cards_only:2026-11-28',
    );
  });

  it('creates a card-only configuration under its name and a fresh versioned key when none exists', async () => {
    const stripe = new FakeStripeCheckoutClient();

    const id = await resolve(stripe);

    const [call] = stripe.paymentMethodConfigurations.createCalls;
    expect(call?.params).toEqual({
      name: CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_NAME,
      card: { display_preference: { preference: 'on' } },
    });
    expect(call?.options?.idempotencyKey).toMatch(
      /^payment_method_configuration:cards_only:2026-11-28:[0-9a-f-]{36}$/,
    );
    expect(id).toBe('pmc_fake_1');
  });

  it('reuses an active configuration with its name that offers only cards', async () => {
    const stripe = new FakeStripeCheckoutClient();
    const existing = stripe.paymentMethodConfigurations.seed({
      name: CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_NAME,
      methodsOn: ['card'],
    });

    await expect(resolve(stripe)).resolves.toBe(existing);

    expect(stripe.paymentMethodConfigurations.createCalls).toEqual([]);
  });

  it('ignores one with its name that offers more than cards, an inactive one, and one with another name', async () => {
    const stripe = new FakeStripeCheckoutClient();
    const configurations = stripe.paymentMethodConfigurations;
    configurations.seed({
      name: CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_NAME,
      methodsOn: ['card', 'cashapp'],
    });
    configurations.seed({
      name: CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_NAME,
      methodsOn: ['card'],
      active: false,
    });
    configurations.seed({ name: 'Default', methodsOn: ['card'] });
    configurations.seed({
      name: CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_NAME,
      methodsOn: [],
    });

    await expect(resolve(stripe)).resolves.toBe('pmc_fake_5');

    expect(configurations.createCalls).toHaveLength(1);
  });

  it('pages through every active configuration before creating one', async () => {
    const stripe = new FakeStripeCheckoutClient();
    const configurations = stripe.paymentMethodConfigurations;
    for (let index = 0; index < 100; index += 1) {
      configurations.seed({ name: `other_${index}`, methodsOn: ['card'] });
    }
    const existing = configurations.seed({
      name: CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_NAME,
      methodsOn: ['card'],
    });

    await expect(resolve(stripe)).resolves.toBe(existing);

    expect(configurations.listCalls).toEqual([
      { active: true, limit: 100 },
      { active: true, limit: 100, starting_after: 'pmc_fake_100' },
    ]);
    expect(configurations.createCalls).toEqual([]);
  });

  it('picks the smallest id when concurrent first requests created two', async () => {
    const stripe = new FakeStripeCheckoutClient();
    const configurations = stripe.paymentMethodConfigurations;
    configurations.seed({ name: 'Default', methodsOn: ['card'] });
    const first = configurations.seed({
      name: CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_NAME,
      methodsOn: ['card'],
    });
    configurations.seed({
      name: CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_NAME,
      methodsOn: ['card'],
    });

    await expect(resolve(stripe)).resolves.toBe(first);
  });

  it('refuses a configuration it created when Stripe turned on more than cards', async () => {
    const stripe = new FakeStripeCheckoutClient();
    stripe.paymentMethodConfigurations.setMethodsOnAtCreation(['link']);
    const logger = new FakeLogger();

    await expect(
      resolveCardOnlyPaymentMethodConfigurationId({ stripe, logger }),
    ).rejects.toMatchObject({ code: 'STRIPE_ERROR' });

    expect(logger.errorCalls).toEqual([
      expect.objectContaining({
        msg: 'Stripe turned on more than cards in the card-only payment-method configuration it created',
        context: expect.objectContaining({
          paymentMethodConfigurationId: 'pmc_fake_1',
          methodsOn: ['card', 'link'],
        }),
      }),
    ]);
  });
});
