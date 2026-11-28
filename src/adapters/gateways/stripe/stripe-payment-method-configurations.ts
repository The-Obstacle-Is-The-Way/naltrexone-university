import { randomUUID } from 'node:crypto';
import type {
  PaymentMethodConfigurationCreateParams,
  StripeClient,
  StripePaymentMethodConfiguration,
} from '@/src/adapters/shared/stripe-types';
import type { Logger } from '@/src/application/ports/logger';
import type { StripeCallBudget } from './stripe-call-budget';
import { callStripeWithRetry } from './stripe-retry';

// BUG-385: the paid portal offers only cards, card wallets included, as
// Checkout's `['card']` allow-list does. Stripe's payment-method
// configurations carry no metadata, so the adapter owns one by this
// versioned name; a change to what it turns on needs a new version.
const PAYMENT_METHOD_CONFIGURATION_VERSION = '2026-11-28';
export const CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_NAME = `app_portal_cards_only:${PAYMENT_METHOD_CONFIGURATION_VERSION}`;
const LIST_PAGE_SIZE = 100;

// Apple Pay and Google Pay pay with a card, so they stay, as in Checkout.
const CARD_METHODS: ReadonlySet<string> = new Set([
  'card',
  'apple_pay',
  'google_pay',
]);

export const CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_PARAMS: PaymentMethodConfigurationCreateParams =
  {
    name: CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_NAME,
    card: { display_preference: { preference: 'on' } },
    apple_pay: { display_preference: { preference: 'on' } },
    google_pay: { display_preference: { preference: 'on' } },
  };

const OFFERS_OTHER_METHODS_MESSAGE =
  'The card-only payment-method configuration offers other methods; the paid portal goes without payment-method updates';

// Stripe gives every method its own field with a display preference, so
// scanning the fields also sees a method Stripe adds later.
export function paymentMethodsOn(
  configuration: StripePaymentMethodConfiguration,
): string[] {
  return Object.entries(configuration)
    .filter(([, setting]) => {
      if (typeof setting !== 'object' || setting === null) return false;
      const preference: unknown = Reflect.get(setting, 'display_preference');
      return (
        typeof preference === 'object' &&
        preference !== null &&
        Reflect.get(preference, 'value') === 'on'
      );
    })
    .map(([method]) => method);
}

function offersOnlyCards(
  configuration: StripePaymentMethodConfiguration,
): boolean {
  const on = paymentMethodsOn(configuration);
  return on.includes('card') && on.every((method) => CARD_METHODS.has(method));
}

// Finds the app's active card-only configuration, or creates it when none
// has its name. One with its name that offers other methods, after a
// Dashboard edit or because Stripe turned on more at creation, is never used,
// and no second one is created beside it: the answer is null, and the paid
// portal goes without payment-method updates until someone looks.
// Concurrent first requests may create two; the smallest id is chosen every
// time.
export async function resolveCardOnlyPaymentMethodConfigurationId({
  stripe,
  logger,
  budget,
}: {
  stripe: Pick<StripeClient, 'paymentMethodConfigurations'>;
  logger: Logger;
  budget?: StripeCallBudget | undefined;
}): Promise<string | null> {
  const configurations = stripe.paymentMethodConfigurations;
  const named: StripePaymentMethodConfiguration[] = [];
  let startingAfter: string | undefined;
  do {
    const cursor = startingAfter;
    const page = await callStripeWithRetry({
      operation: 'paymentMethodConfigurations.list',
      fn: () =>
        configurations.list({
          active: true,
          limit: LIST_PAGE_SIZE,
          ...(cursor ? { starting_after: cursor } : {}),
        }),
      logger,
      budget,
    });
    named.push(
      ...page.data.filter(
        (configuration) =>
          configuration.name === CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_NAME,
      ),
    );
    startingAfter = page.has_more ? page.data.at(-1)?.id : undefined;
  } while (startingAfter);

  const [smallest] = named
    .filter(offersOnlyCards)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  if (smallest) return smallest.id;
  if (named.length > 0) {
    logger.error(
      {
        paymentMethodConfigurationIds: named.map(({ id }) => id),
        methodsOn: named.map(paymentMethodsOn),
      },
      OFFERS_OTHER_METHODS_MESSAGE,
    );
    return null;
  }

  const idempotencyKey = `payment_method_configuration:cards_only:${PAYMENT_METHOD_CONFIGURATION_VERSION}:${randomUUID()}`;
  const created = await callStripeWithRetry({
    operation: 'paymentMethodConfigurations.create',
    fn: () =>
      configurations.create(CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_PARAMS, {
        idempotencyKey,
      }),
    logger,
    budget,
  });
  if (!offersOnlyCards(created)) {
    logger.error(
      {
        paymentMethodConfigurationIds: [created.id],
        methodsOn: [paymentMethodsOn(created)],
      },
      OFFERS_OTHER_METHODS_MESSAGE,
    );
    return null;
  }
  return created.id;
}
