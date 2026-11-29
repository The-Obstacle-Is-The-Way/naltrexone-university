import {
  HTTP_BAD_REQUEST,
  HTTP_CONFLICT,
  HTTP_INTERNAL_SERVER_ERROR,
  HTTP_TOO_MANY_REQUESTS,
} from '@/src/adapters/shared/http-status';
import { isTransientExternalError } from '@/src/adapters/shared/retry';

function getStringProp(value: unknown, key: string): string | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  return typeof record[key] === 'string' ? record[key] : null;
}

function getNumberProp(value: unknown, key: string): number | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  return typeof record[key] === 'number' ? record[key] : null;
}

/**
 * A failure that means Stripe is unreachable or failing: a network error, a
 * 5xx or a 429, or one of the SDK's outage classes whatever its status:
 * - `StripeConnectionError`, a lost connection, the SDK's own timeout, or a
 *   response body cut off before it completed (stripe-node 23 and later),
 *   with neither a code nor a status;
 * - `StripeRateLimitError`, which can arrive as a 400.
 *
 * The SDK also raises `StripeAPIError` for any status it has no class for. It
 * counts only with no status: a response whose body is not JSON, such as a
 * proxy's 5xx page. A 409 conflict with another request is Stripe answering,
 * as is any refusal of the request itself (#1440 review).
 */
export function isStripeOutage(error: unknown): boolean {
  if (isTransientExternalError(error)) return true;
  const type = getStringProp(error, 'type');
  if (type === 'StripeConnectionError' || type === 'StripeRateLimitError') {
    return true;
  }
  return (
    type === 'StripeAPIError' &&
    getNumberProp(error, 'statusCode') === null &&
    getNumberProp(error, 'status') === null
  );
}

/** The SDK's class for a lost connection, a timeout or a cut-off body. */
export function isStripeConnectionError(error: unknown): boolean {
  return getStringProp(error, 'type') === 'StripeConnectionError';
}

export function isAlreadyCanceledError(error: unknown): boolean {
  const rawType = getStringProp(error, 'rawType');
  if (rawType !== 'invalid_request_error') {
    return false;
  }

  const code = getStringProp(error, 'code');
  if (code === 'resource_missing') {
    return true;
  }

  const message = getStringProp(error, 'message')?.toLowerCase();
  return (
    message?.includes('already canceled') === true ||
    message?.includes('no such subscription') === true
  );
}

// A 4xx other than a conflict or a rate limit is Stripe's lasting refusal,
// such as a key that may not read payment-method configurations. Anything
// else, a dropped connection, a conflicting concurrent request (which
// Stripe's SDK itself retries), a rate limit, a Stripe outage or an open
// circuit, may pass on a later try.
export function isLastingStripeRefusal(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const status: unknown = Reflect.get(error, 'statusCode');
  return (
    typeof status === 'number' &&
    status >= HTTP_BAD_REQUEST &&
    status < HTTP_INTERNAL_SERVER_ERROR &&
    status !== HTTP_CONFLICT &&
    status !== HTTP_TOO_MANY_REQUESTS
  );
}
