import { describe, expect, it } from 'vitest';
import { runStripeCheckoutClientContract } from './stripe-checkout-client-contract';

describe('Stripe Checkout client contract registration', () => {
  it('registers reporter-stable literal case names', () => {
    const registeredNames: string[] = [];

    runStripeCheckoutClientContract(
      'registration probe',
      async () => {
        throw new Error('Registration must not create a harness');
      },
      (_name, registerCases) => registerCases(),
      (name) => {
        registeredNames.push(name);
      },
    );

    expect(registeredNames).toEqual([
      'replays a frozen create response while retrieve exposes terminal live state',
      'lists Sessions in reverse chronology with starting_after and has_more',
      'keeps terminal Sessions visible in unfiltered listings',
      'rejects an idempotency key reused with different parameters',
      "lists a customer's Subscriptions by id and status and retrieves them by id",
      'cancels a Subscription once and rejects a repeat cancel as resource_missing',
      'finds Customers by whole, case-insensitive metadata value through Search once indexed',
      'attaches a PaymentMethod to one customer only and retires it once detached',
      "sets a Subscription's default only to a PaymentMethod on its customer",
      'creates a portal configuration once per idempotency key and lists it among the active ones',
      'retrieves a Customer by id with its metadata, answers a deleted one as deleted without metadata, and refuses an unknown id as resource_missing',
      'expires an open Session, replays a same-key repeat, and refuses a fresh expire of an expired Session or of an unknown id',
      "reads a customer's blocking Subscriptions, normalized, through the checkout-refusal adapter and leaves out a canceled one",
      'leaves one open Session, the newer, when the checkout adapter retries a request that could not expire the earlier one',
      'narrows a paid or trial subscription Session to cards when its allow-list names only cards, while one with no allow-list offers more',
      'creates a card-only payment-method configuration once per idempotency key, lists it among the active ones until it is deactivated, and names it in a paid portal configuration',
      "sets a Subscription's invoice payment methods to cards, and reads its default and its customer's invoice default expanded",
      'reads only the requested subscription for portal review, tracks its cancellation date and rejects missing or mismatched owners',
    ]);
  });

  it('gives only the Search case a budget beyond Stripe indexing', () => {
    const budgets: Array<number | undefined> = [];

    runStripeCheckoutClientContract(
      'registration probe',
      async () => {
        throw new Error('Registration must not create a harness');
      },
      (_name, registerCases) => registerCases(),
      (_name, _run, timeoutMs) => {
        budgets.push(timeoutMs);
      },
    );

    expect(budgets).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      120_000,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });
});
