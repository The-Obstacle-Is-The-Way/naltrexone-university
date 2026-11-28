import { describe, expect, it } from 'vitest';
import type { PaymentMethodConfigurationCreateParams } from '@/src/adapters/shared/stripe-types';
import { FakeStripePaymentMethodConfigurations } from './fake-stripe-payment-method-configurations';

const cardsOnly: PaymentMethodConfigurationCreateParams = {
  name: 'cards only',
  card: { display_preference: { preference: 'on' } },
};

function methodsOn(configuration: object): string[] {
  return Object.entries(configuration)
    .filter(
      ([, value]) =>
        typeof value === 'object' &&
        value !== null &&
        'display_preference' in value &&
        (value as { display_preference: { value: string } }).display_preference
          .value === 'on',
    )
    .map(([method]) => method);
}

describe('FakeStripePaymentMethodConfigurations', () => {
  // Stripe TEST mode, 2026-11-28: a configuration created with only `card`
  // on reads back with card on and every other method off.
  it('creates an active configuration with only the methods the request turns on', async () => {
    const configurations = new FakeStripePaymentMethodConfigurations();

    const created = await configurations.create(cardsOnly, {
      idempotencyKey: 'key_cards_only',
    });

    expect(created).toMatchObject({ active: true, name: 'cards only' });
    expect(methodsOn(created)).toEqual(['card']);
    expect(methodsOn(created).length).toBeLessThan(Object.keys(created).length);
  });

  it('turns on the methods a case says Stripe turns on for every new configuration', async () => {
    const configurations = new FakeStripePaymentMethodConfigurations();
    configurations.setMethodsOnAtCreation(['link']);

    const created = await configurations.create(cardsOnly);

    expect(methodsOn(created)).toEqual(['card', 'link']);
  });

  it('replays a create under the same key and refuses the key with other parameters', async () => {
    const configurations = new FakeStripePaymentMethodConfigurations();
    const options = { idempotencyKey: 'key_cards_only' };
    const first = await configurations.create(cardsOnly, options);

    const replay = await configurations.create(cardsOnly, options);

    expect(replay.id).toBe(first.id);
    await expect(
      configurations.create({ ...cardsOnly, name: 'other' }, options),
    ).rejects.toMatchObject({
      type: 'StripeIdempotencyError',
      statusCode: 400,
    });
    expect(configurations.createCalls).toHaveLength(3);
  });

  it('lists the active configurations by cursor and leaves out inactive ones', async () => {
    const configurations = new FakeStripePaymentMethodConfigurations();
    const first = configurations.seed({ name: 'a', methodsOn: ['card'] });
    configurations.seed({ name: 'b', methodsOn: ['card'], active: false });
    const third = configurations.seed({
      name: 'c',
      methodsOn: ['card', 'cashapp'],
    });

    const page = await configurations.list({ active: true, limit: 1 });
    const next = await configurations.list({
      active: true,
      limit: 1,
      starting_after: page.data[0]?.id ?? '',
    });

    expect(page.data.map(({ id }) => id)).toEqual([first]);
    expect(page.has_more).toBe(true);
    expect(next.data.map(({ id }) => id)).toEqual([third]);
    expect(next.has_more).toBe(false);
    expect(methodsOn(next.data[0] ?? {})).toEqual(['card', 'cashapp']);
    expect(configurations.listCalls).toHaveLength(2);
  });
});
