// The request ID every refusal from a Stripe fake carries.
export const FAKE_STRIPE_REQUEST_ID = 'req_fake';

// stripe-node names each error class after Stripe's raw type, so the two
// travel as a pair.
type StripeRefusalKind =
  | { type: 'StripeInvalidRequestError'; rawType: 'invalid_request_error' }
  | { type: 'StripeIdempotencyError'; rawType: 'idempotency_error' };

type StripeRefusalFields = StripeRefusalKind & {
  statusCode: number;
  code?: string;
  param?: string;
};

/**
 * A refusal as stripe-node raises it. Since 23.2.0 the SDK puts the
 * response's request ID in front of Stripe's text, so `message` reads
 * `[req_…] <text>`. The shared fake↔Stripe contract pins that shape against
 * TEST mode (`tests/shared/stripe-checkout-client-contract.ts`).
 */
export function stripeRefusal(
  text: string,
  fields: StripeRefusalFields,
): Error {
  return Object.assign(new Error(`[${FAKE_STRIPE_REQUEST_ID}] ${text}`), {
    ...fields,
    requestId: FAKE_STRIPE_REQUEST_ID,
  });
}

const SAME_KEY_DIFFERENT_PARAMETERS =
  'Keys for idempotent requests can only be used with the same parameters they were first used with.';

/** Stripe's 400 for an idempotency key reused with different parameters. */
export function idempotencyKeyReuseRefusal(): Error {
  return stripeRefusal(SAME_KEY_DIFFERENT_PARAMETERS, {
    type: 'StripeIdempotencyError',
    rawType: 'idempotency_error',
    statusCode: 400,
  });
}
