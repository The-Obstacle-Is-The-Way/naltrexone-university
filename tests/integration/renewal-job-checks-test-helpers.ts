import { and, eq } from 'drizzle-orm';
import { rateLimits } from '@/db/schema';
import type { SignedOutReader } from '@/src/adapters/jobs/preview-login-check';
import {
  OPERATIONAL_ALERT_WATCHER_WORKFLOW,
  PRODUCTION_RELEASE_WATCH_WORKFLOW,
  SCHEDULED_WATCHES,
  type ScheduledWorkflows,
  UPSTREAM_ADVISORY_WATCH_WORKFLOW,
} from '@/src/adapters/jobs/scheduled-checks';
import type { DrizzleDb } from '@/src/adapters/shared/database-types';

// The renewal job's outside checks, answered without leaving the test.

// DEBT-505, DEBT-523: tests never call GitHub; here its scheduled checks,
// the watcher and the watches all ran at `at`.
export function scheduledWorkflowsRunningAt(at: Date): ScheduledWorkflows {
  return {
    read: async () => ({
      workflows: [OPERATIONAL_ALERT_WATCHER_WORKFLOW, ...SCHEDULED_WATCHES].map(
        (path) => ({ path, state: 'active', createdAt: at }),
      ),
      watcherLastSuccessAt: at,
      watchLastScheduledSuccessAt: {
        [PRODUCTION_RELEASE_WATCH_WORKFLOW]: at,
        [UPSTREAM_ADVISORY_WATCH_WORKFLOW]: at,
      },
    }),
  };
}

// DEBT-542: tests never call the preview; here the `dev` alias answers with
// Vercel's login.
export const PREVIEW_LOGIN_CHECK_ORIGIN =
  'https://naltrexone-university-git-dev-team-slug.vercel.app';
export const previewAnsweringWithLogin: SignedOutReader = {
  read: async () => ({
    status: 302,
    location: 'https://vercel.com/sso-api?url=x',
  }),
};

export function recordOpenPreviewRead(requested: string[]): SignedOutReader {
  return {
    read: async (url) => {
      requested.push(url.href);
      return { status: 200, location: null };
    },
  };
}

// The test clock is on a six-hour cooldown window boundary.
export async function previewAlertCount(
  db: DrizzleDb,
  key: string,
  windowStart: Date,
): Promise<number> {
  const row = await db.query.rateLimits.findFirst({
    where: and(
      eq(rateLimits.key, key),
      eq(rateLimits.windowStart, windowStart),
    ),
  });
  return row?.count ?? 0;
}
