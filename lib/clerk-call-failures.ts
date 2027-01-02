import { clerkBackendCallKeys } from '@/src/adapters/shared/clerk-backend-call-keys';
import {
  CLERK_BACKEND_CALL_FAILURE_ALERT_THRESHOLD,
  CLERK_SESSION_TOKEN_REJECTED_ALERT_THRESHOLD,
} from '@/src/adapters/shared/rate-limits';
import { projectSafeErrorDiagnostics } from '@/src/adapters/shared/safe-error-diagnostics';
import type { RateLimiter } from '@/src/application/ports/gateways';
import type { OperationalAlerts } from '@/src/application/ports/operational-alerts';
import { cookieHeaderAsClerkReadsIt } from './clerk-backend-call-limit';
import { raiseOperationalAlert } from './operational-alerts';

// DEBT-503 item 3: Clerk's middleware returns an auth response when these
// Backend API calls fail (`@clerk/backend` 3.37.0). We read its auth reason
// and, for a nonce lookup, check for a request nonce and Set-Cookie headers.
// Clerk also logs a failed nonce lookup to the console (dist/internal.js:7990).
// `keys`: the signing keys, without which this server instance treats
// signed-in visitors as signed out. `refresh`: an
// expired session token's refresh, which can lead to a handshake on navigation.
// `handshake`: the lookup of the nonce that handshake returns with, which
// signs the visitor out when it fails. `signature` (DEBT-503 item 5): a
// session token whose signature failed, as every token does when a configured
// CLERK_JWT_KEY is not Clerk's signing key.
export type ClerkCallFailure = 'keys' | 'refresh' | 'handshake' | 'signature';

const REFRESH_FAILED = 'session-token-expired-refresh-';

// Refresh reasons decided before Clerk answered, or after it answered with a
// token: none is Clerk failing the call.
const REFRESH_FAILED_WITHOUT_CLERK = new Set([
  'non-eligible-no-refresh-cookie',
  'non-eligible-non-get',
  'invalid-session-token',
  'missing-api-client',
  'missing-session-token',
  'missing-refresh-token',
  'expired-session-token-decode-failed',
  'expired-session-token-missing-sid-claim',
  'unexpected-sdk-error',
]);

// auth.protect() answers a signed-out protected fetch or server action with
// Clerk's 404 rewrite, which sets this reason; Clerk then appends the
// request's own, so the header reads "protect-rewrite, <reason>".
const PROTECT_REWRITE = 'protect-rewrite';

function clerkAuthReason(response: Response): string {
  const reasons = (response.headers.get('x-clerk-auth-reason') ?? '')
    .split(',')
    .map((reason) => reason.trim())
    .filter((reason) => reason !== PROTECT_REWRITE);
  return reasons.at(-1) ?? '';
}

/**
 * DEBT-503 item 4: whether Clerk found the session token expired and, handed
 * no refresh cookie, did not refresh it: a page load goes through Clerk's
 * handshake, and a router request is answered signed out (on a protected
 * page, turned away). The proxy withholds
 * that cookie from a request the limiter did not count.
 */
export function clerkWantedWithheldRefresh(response: Response): boolean {
  return (
    clerkAuthReason(response) ===
    `${REFRESH_FAILED}non-eligible-no-refresh-cookie`
  );
}

// A failed refresh's reason ends in the code Clerk's Backend API gave, such as
// `too_many_requests`. The log line carries it only as a short identifier.
const REFRESH_FAILURE_CODE_MAX_LENGTH = 64;
const REFRESH_FAILURE_CODE = new RegExp(
  `^[a-z0-9_-]{1,${REFRESH_FAILURE_CODE_MAX_LENGTH}}$`,
);

/**
 * DEBT-503 item 3: the code Clerk's Backend API gave for a refresh it failed,
 * read from Clerk's auth reason; `unrecognized` when the reason ends in
 * anything but a short identifier, and undefined when the answer is not a
 * failed refresh.
 */
export function clerkRefreshFailureCode(
  response: Response,
): string | undefined {
  const reason = clerkAuthReason(response);
  if (!reason.startsWith(REFRESH_FAILED)) return undefined;
  const code = reason.slice(REFRESH_FAILED.length);
  return REFRESH_FAILURE_CODE.test(code) ? code : 'unrecognized';
}

type AnsweredRequest = {
  nextUrl: { searchParams: Pick<URLSearchParams, 'get'> };
  headers: Pick<Headers, 'get'>;
};

const HANDSHAKE_NONCE = '__clerk_handshake_nonce';

// Clerk looks up a nonce from the query or, failing that, from a cookie of
// the same name, and only one that is not empty (`@clerk/backend` 3.37.0,
// `dist/internal.js:1258`). The cookie is read with Clerk's parser, so a
// value that does not percent-decode reads as it does for Clerk.
function carriesHandshakeNonce(request: AnsweredRequest): boolean {
  return Boolean(
    request.nextUrl.searchParams.get(HANDSHAKE_NONCE) ||
      cookieHeaderAsClerkReadsIt(request.headers.get('cookie') ?? '').get(
        HANDSHAKE_NONCE,
      ),
  );
}

/**
 * The Clerk call that failed behind this answer from Clerk's middleware, or
 * null. A nonce lookup that failed sets no cookies; one that succeeded sets
 * at least the client's cookie, even for a signed-out visitor.
 */
export function clerkCallFailure(
  request: AnsweredRequest,
  response: Response,
): ClerkCallFailure | null {
  const reason = clerkAuthReason(response);
  if (reason === 'jwk-remote-failed-to-load') return 'keys';
  if (reason === 'token-invalid-signature') return 'signature';
  if (
    reason.startsWith(REFRESH_FAILED) &&
    !REFRESH_FAILED_WITHOUT_CLERK.has(reason.slice(REFRESH_FAILED.length))
  ) {
    return 'refresh';
  }
  if (
    reason === 'session-token-missing' &&
    carriesHandshakeNonce(request) &&
    response.headers.getSetCookie().length === 0
  ) {
    return 'handshake';
  }
  return null;
}

export type ClerkCallFailureReporting = {
  loadLimiter: () => Promise<RateLimiter>;
  loadAlerts: () => Promise<OperationalAlerts>;
};

/**
 * Logs the failure, with the code Clerk gave when there is one, then alerts
 * the owner through the bounded alert path:
 * at once for the signing keys, which never fail in normal operation, under
 * their own kind, since every visitor on the instance is signed out; and for
 * refreshes and nonce lookups once more than the threshold fail in a minute,
 * since some fail for ordinary reasons. It runs after the response, and never
 * rejects.
 */
export async function reportClerkCallFailure(
  failure: ClerkCallFailure,
  { loadLimiter, loadAlerts }: ClerkCallFailureReporting,
  code?: string,
): Promise<void> {
  // A rejected signature is its own condition: a forged token, or every
  // token when the configured key is wrong. It counts apart, so forgeries
  // never mask Clerk's failures, and its alert names the key.
  const signature = failure === 'signature';
  console.warn(
    signature
      ? { event: 'clerk_session_token_rejected' }
      : {
          event: 'clerk_backend_call_failed',
          call: failure,
          ...(code === undefined ? {} : { code }),
        },
  );
  if (failure !== 'keys') {
    try {
      const limiter = await loadLimiter();
      const counted = await limiter.limit(
        signature
          ? {
              key: clerkBackendCallKeys.tokenRejected,
              ...CLERK_SESSION_TOKEN_REJECTED_ALERT_THRESHOLD,
            }
          : {
              key: clerkBackendCallKeys.callFailed,
              ...CLERK_BACKEND_CALL_FAILURE_ALERT_THRESHOLD,
            },
      );
      if (counted.success) return;
    } catch (error) {
      console.error({
        event: 'clerk_backend_call_failure_count_unavailable',
        error: projectSafeErrorDiagnostics(error),
      });
      return;
    }
  }
  await raiseOperationalAlert(
    loadAlerts,
    signature
      ? 'clerk_session_tokens_rejected'
      : failure === 'keys'
        ? 'clerk_signing_keys_unavailable'
        : 'clerk_backend_calls_refused',
  );
}
