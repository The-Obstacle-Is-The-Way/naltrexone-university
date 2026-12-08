import { describe, expect, it } from 'vitest';
import {
  isAlreadyCanceledError,
  isLastingStripeRefusal,
  isStripeOutage,
} from './stripe-errors';

describe('isAlreadyCanceledError', () => {
  it('returns true for resource_missing with invalid_request_error', () => {
    const error = Object.assign(new Error('No such subscription: sub_123'), {
      rawType: 'invalid_request_error',
      code: 'resource_missing',
    });
    expect(isAlreadyCanceledError(error)).toBe(true);
  });

  // Since stripe-node 23.2.0 an API error's message starts with its request
  // ID, so a match anchored at the start would miss every real error.
  it('returns true when message contains "already canceled"', () => {
    const error = Object.assign(
      new Error('[req_123] This subscription has already canceled'),
      {
        rawType: 'invalid_request_error',
        code: 'some_other_code',
        requestId: 'req_123',
      },
    );
    expect(isAlreadyCanceledError(error)).toBe(true);
  });

  it('returns true when message contains "no such subscription"', () => {
    const error = Object.assign(new Error('[req_123] No such subscription'), {
      rawType: 'invalid_request_error',
      code: 'some_other_code',
      requestId: 'req_123',
    });
    expect(isAlreadyCanceledError(error)).toBe(true);
  });

  it('returns false for non-invalid_request_error rawType', () => {
    const error = Object.assign(new Error('Invalid API Key provided'), {
      rawType: 'authentication_error',
      code: 'resource_missing',
    });
    expect(isAlreadyCanceledError(error)).toBe(false);
  });

  it('returns false for invalid_request_error with unrelated code and message', () => {
    const error = Object.assign(new Error('Invalid parameter: price'), {
      rawType: 'invalid_request_error',
      code: 'parameter_invalid',
    });
    expect(isAlreadyCanceledError(error)).toBe(false);
  });

  it('returns false for non-object errors', () => {
    expect(isAlreadyCanceledError('string error')).toBe(false);
    expect(isAlreadyCanceledError(null)).toBe(false);
    expect(isAlreadyCanceledError(undefined)).toBe(false);
  });
});

// DEBT-501 item 6: shaped as stripe-node 23 raises them (Error.js,
// RequestSender.js): each carries its class name as `type`.
function stripeError(type: string, extra: Record<string, unknown> = {}) {
  return Object.assign(new Error(type), { type, ...extra });
}

describe('isStripeOutage', () => {
  it.each([
    [
      'a network error',
      Object.assign(new Error('reset'), { code: 'ECONNRESET' }),
    ],
    ['a 5xx', stripeError('StripeAPIError', { statusCode: 503 })],
    ['a 429', stripeError('StripeRateLimitError', { statusCode: 429 })],
    // A lost connection, a timeout, or a body cut off mid-stream.
    [
      'a lost connection, with no code or status',
      stripeError('StripeConnectionError'),
    ],
    // A response whose body is not JSON, such as a proxy's 5xx page.
    ['an API error with no status', stripeError('StripeAPIError')],
    // Stripe can answer a rate limit as a 400 with code rate_limit.
    [
      'a rate limit sent as a 400',
      stripeError('StripeRateLimitError', {
        statusCode: 400,
        code: 'rate_limit',
      }),
    ],
  ])('counts %s', (_case, error) => {
    expect(isStripeOutage(error)).toBe(true);
  });

  it.each([
    [
      'an invalid request',
      stripeError('StripeInvalidRequestError', { statusCode: 400 }),
    ],
    ['a declined card', stripeError('StripeCardError', { statusCode: 402 })],
    ['a conflict', stripeError('StripeIdempotencyError', { statusCode: 400 })],
    [
      'a missing resource',
      stripeError('StripeInvalidRequestError', { statusCode: 404 }),
    ],
    // stripe-node raises a 409 conflict, such as a concurrent request, as a
    // StripeAPIError with its status (#1440 review).
    [
      'a conflict with another request',
      stripeError('StripeAPIError', { statusCode: 409 }),
    ],
  ])('does not count %s, which is Stripe answering', (_case, error) => {
    expect(isStripeOutage(error)).toBe(false);
  });
});

describe('isLastingStripeRefusal', () => {
  it.each([400, 403, 404])(
    'treats a %i answer as a lasting refusal',
    (statusCode) => {
      expect(isLastingStripeRefusal({ statusCode })).toBe(true);
    },
  );

  // Stripe's SDK retries a 409, a conflicting concurrent request, as it
  // does a 429.
  it.each([409, 429, 500, 503])(
    'treats a %i answer as one a later try may pass',
    (statusCode) => {
      expect(isLastingStripeRefusal({ statusCode })).toBe(false);
    },
  );

  // stripe-node raises StripeRateLimitError for a 400 whose code is
  // rate_limit, as for a 429.
  it('treats a rate limit sent as a 400 as one a later try may pass', () => {
    expect(
      isLastingStripeRefusal({
        type: 'StripeRateLimitError',
        statusCode: 400,
        code: 'rate_limit',
      }),
    ).toBe(false);
  });

  it('treats an error without a numeric status as one a later try may pass', () => {
    expect(isLastingStripeRefusal(new Error('socket hang up'))).toBe(false);
    expect(isLastingStripeRefusal({ statusCode: '400' })).toBe(false);
    expect(isLastingStripeRefusal(null)).toBe(false);
  });
});
