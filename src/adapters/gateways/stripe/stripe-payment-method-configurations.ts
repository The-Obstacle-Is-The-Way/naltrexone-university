import { randomUUID } from 'node:crypto';
import type {
  PaymentMethodConfigurationCreateParams,
  StripeClient,
  StripePaymentMethodConfiguration,
} from '@/src/adapters/shared/stripe-types';
import { ApplicationError } from '@/src/application/errors';
import type { Logger } from '@/src/application/ports/logger';
import type { StripeCallBudget } from './stripe-call-budget';
import { callStripeWithRetry } from './stripe-retry';

// BUG-385: the paid portal offers only cards, as Checkout does. Stripe's
// payment-method configurations carry no metadata, so the adapter owns one
// by this versioned name; a change to what it turns on needs a new version.
const PAYMENT_METHOD_CONFIGURATION_VERSION = '2026-11-28';
export const CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_NAME = `app_portal_cards_only:${PAYMENT_METHOD_CONFIGURATION_VERSION}`;
const LIST_PAGE_SIZE = 100;

const CARD_ONLY_PARAMS: PaymentMethodConfigurationCreateParams = {
  name: CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_NAME,
  card: { display_preference: { preference: 'on' } },
};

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
  return on.length === 1 && on[0] === 'card';
}

// Finds the app's active card-only configuration, or creates it. A
// configuration with the name that offers more, say after a Dashboard edit,
// is never used. Concurrent first requests may create two; the smallest id
// is chosen every time.
export async function resolveCardOnlyPaymentMethodConfigurationId({
  stripe,
  logger,
  budget,
}: {
  stripe: Pick<StripeClient, 'paymentMethodConfigurations'>;
  logger: Logger;
  budget?: StripeCallBudget | undefined;
}): Promise<string> {
  const configurations = stripe.paymentMethodConfigurations;
  const matches: StripePaymentMethodConfiguration[] = [];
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
    matches.push(
      ...page.data.filter(
        (configuration) =>
          configuration.name === CARD_ONLY_PAYMENT_METHOD_CONFIGURATION_NAME &&
          offersOnlyCards(configuration),
      ),
    );
    startingAfter = page.has_more ? page.data.at(-1)?.id : undefined;
  } while (startingAfter);

  const [smallest] = matches.sort((a, b) => (a.id < b.id ? -1 : 1));
  if (smallest) return smallest.id;

  const idempotencyKey = `payment_method_configuration:cards_only:${PAYMENT_METHOD_CONFIGURATION_VERSION}:${randomUUID()}`;
  const created = await callStripeWithRetry({
    operation: 'paymentMethodConfigurations.create',
    fn: () => configurations.create(CARD_ONLY_PARAMS, { idempotencyKey }),
    logger,
    budget,
  });
  if (!offersOnlyCards(created)) {
    logger.error(
      {
        paymentMethodConfigurationId: created.id,
        methodsOn: paymentMethodsOn(created),
      },
      'Stripe turned on more than cards in the card-only payment-method configuration it created',
    );
    throw new ApplicationError(
      'STRIPE_ERROR',
      'Stripe payment-method configuration offers more than cards',
    );
  }
  return created.id;
}
