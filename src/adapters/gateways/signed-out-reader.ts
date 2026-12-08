import {
  type SignedOutReader,
  SignedOutReadUnanswered,
} from '@/src/adapters/jobs/preview-login-check';
import { suppressServerTracing } from '@/src/adapters/shared/server-tracing';

/**
 * DEBT-542: how long a signed-out read waits. Longer than the `dev` alias's
 * health route may run (its maxDuration, 10 seconds), so a slow open preview
 * can still answer in time. The cron route integration test compares both.
 */
export const SIGNED_OUT_READ_TIMEOUT_MS = 15_000;

/**
 * Reads an address as a stranger does, through the runtime's fetch: a GET
 * with no cookies or credentials, its redirect not followed. Node's fetch,
 * unlike a browser's, hands back a manual redirect's own status and address.
 * A timeout or a network failure rejects as `SignedOutReadUnanswered`.
 */
export function createSignedOutReader(
  deps: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): SignedOutReader {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.timeoutMs ?? SIGNED_OUT_READ_TIMEOUT_MS;
  return {
    read: async (url) => {
      const signal = AbortSignal.timeout(timeoutMs);
      let response: Response;
      try {
        // Both Next and the HTTP client can put the private alias in a span.
        response = await suppressServerTracing(() =>
          fetchImpl(url.href, {
            method: 'GET',
            redirect: 'manual',
            cache: 'no-store',
            headers: { 'user-agent': 'addiction-boards-preview-login-check' },
            signal,
          }),
        );
      } catch {
        // No answer at all: a timeout or a network failure.
        throw new SignedOutReadUnanswered();
      }
      void response.body?.cancel().catch(() => {
        // Best-effort cleanup: the answer has arrived, and a failure to
        // release its unread body says nothing about the preview's login.
      });
      return {
        status: response.status,
        location: response.headers.get('location'),
      };
    },
  };
}
