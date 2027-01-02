import { getSessionClerkUserId } from '@/lib/session-clerk-user-id';
import { CHANGED_OFFER_RATE_LIMIT } from '@/src/adapters/shared/rate-limits';
import type { RateLimiter } from '@/src/application/ports/gateways';
import type { PageRequest } from '@/src/application/ports/operational-alerts';
import {
  type AfterReplyDeps,
  appAfterReplyDeps,
  withoutFailing,
} from './alert-after-reply';
import { raiseOperationalAlert } from './operational-alerts';

export type ReportChangedOffer = (request: PageRequest) => Promise<void>;

type ReportDeps = AfterReplyDeps & {
  getSessionClerkUserId: () => Promise<string | null>;
  loadRateLimiter: () => Promise<RateLimiter>;
};

const defaultDeps: ReportDeps = {
  ...appAfterReplyDeps,
  getSessionClerkUserId,
  async loadRateLimiter() {
    const { createContainer } = await import('@/lib/container');
    return createContainer().createRateLimiter();
  },
};

/**
 * DEBT-559: terms changed after a page had shown them, so the server refused
 * to sell under the old ones. The page then shows the new terms. So the same
 * learner meets this once, unless the page goes on showing old terms. Then
 * nobody can subscribe or add a card there, and the owner hears of it.
 */
export function reportChangedOffer(
  request: PageRequest,
  deps: ReportDeps = defaultDeps,
): Promise<void> {
  const { logger } = deps;
  return withoutFailing(logger, { request }, async () => {
    // Read now: after the reply, the request can no longer be read.
    const clerkUserId = await deps.getSessionClerkUserId();
    await deps.runAfterReply(() =>
      withoutFailing(logger, { request }, async () => {
        const rateLimiter = await deps.loadRateLimiter();
        const isFirst = await rateLimiter.limit({
          key: `changed-offer:${request}:${clerkUserId}`,
          ...CHANGED_OFFER_RATE_LIMIT,
        });
        if (isFirst.success) return;
        await raiseOperationalAlert(
          deps.loadAlerts,
          `page_shows_old_terms.${request}`,
        );
      }),
    );
  });
}
