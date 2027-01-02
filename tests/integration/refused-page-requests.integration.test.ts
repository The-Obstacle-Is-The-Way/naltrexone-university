import { eq, inArray } from 'drizzle-orm';
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { POST as submitExam } from '@/app/api/practice/exam-submission/route';
import * as schema from '@/db/schema';
import { setBookmark } from '@/src/adapters/controllers/bookmark-controller';
import { OPERATIONAL_ALERT_COOLDOWN_KEY_PREFIX } from '@/src/adapters/gateways/cooldown-operational-alerts';
import {
  restoreProcessEnv,
  snapshotProcessEnv,
} from '@/tests/shared/process-env';
import {
  cleanupAfterEach,
  closeConnection,
  createCleanupState,
  createIntegrationDb,
} from './helpers';

// Neither can be injected into the app's own report: Clerk says here that a
// learner is signed in, and Next keeps what is to run after the reply.
const { afterReply, visitor } = vi.hoisted(() => ({
  afterReply: [] as Array<() => Promise<void>>,
  visitor: { userId: 'user_signed_in' as string | null },
}));
vi.mock('@clerk/nextjs/server', () => ({
  auth: async () => visitor,
}));
vi.mock('next/server', () => ({
  after: (work: () => Promise<void>) => {
    afterReply.push(work);
  },
}));

const { db, sql } = createIntegrationDb();
const cleanup = createCleanupState();
const ORIGINAL_ENV = snapshotProcessEnv();

const SHARED_KEY = `${OPERATIONAL_ALERT_COOLDOWN_KEY_PREFIX}page_request_refused`;
const BOOKMARK_KEY = `${SHARED_KEY}.setBookmark`;

beforeEach(async () => {
  // The app's own keys: an E2E run on this database leaves its counts there.
  const keys = [SHARED_KEY, BOOKMARK_KEY];
  await db
    .delete(schema.rateLimits)
    .where(inArray(schema.rateLimits.key, keys));
  cleanup.rateLimitKeys.push(...keys);
});

afterEach(async () => {
  afterReply.length = 0;
  visitor.userId = 'user_signed_in';
  restoreProcessEnv(ORIGINAL_ENV);
  await cleanupAfterEach(db, cleanup);
});

afterAll(async () => {
  await closeConnection(sql);
});

async function alertsCounted(key: string): Promise<number> {
  const rows = await db
    .select({ count: schema.rateLimits.count })
    .from(schema.rateLimits)
    .where(eq(schema.rateLimits.key, key));
  return rows.reduce((total, row) => total + row.count, 0);
}

// DEBT-559: every other test hands in a report of its own. This one proves
// that the app's own reaches the alerts that email the owner.
describe('a request that the server refuses', () => {
  it("counts one alert of its own in the app's shared cooldown, after the reply", async () => {
    // .env.test skips Clerk; this report must ask who is signed in.
    process.env.NEXT_PUBLIC_SKIP_CLERK = 'false';

    await expect(
      setBookmark({ questionId: 'not-a-uuid', bookmarked: true }),
    ).resolves.toMatchObject({
      ok: false,
      error: {
        code: 'VALIDATION_ERROR',
        fieldErrors: { questionId: expect.any(Array) },
      },
    });
    expect(await alertsCounted(BOOKMARK_KEY)).toBe(0);

    await Promise.all(afterReply.map((work) => work()));
    expect(await alertsCounted(BOOKMARK_KEY)).toBe(1);
  });

  // Anyone can send a made-up request to a public page.
  it('alerts nobody when the visitor is not signed in', async () => {
    process.env.NEXT_PUBLIC_SKIP_CLERK = 'false';
    visitor.userId = null;

    await expect(
      setBookmark({ questionId: 'not-a-uuid', bookmarked: true }),
    ).resolves.toMatchObject({ error: { code: 'VALIDATION_ERROR' } });

    expect(afterReply).toEqual([]);
  });

  // The one request that is not a server action.
  it.each([
    ['without an exam', 'https://example.org', 200],
    ['that seems to come from another site', 'https://example.net', 403],
  ])('reports an exam submission %s', async (_case, origin, status) => {
    process.env.NEXT_PUBLIC_SKIP_CLERK = 'false';

    const response = await submitExam(
      new Request('https://example.org/api/practice/exam-submission', {
        method: 'POST',
        headers: { origin, host: 'example.org' },
        body: '{}',
      }),
    );

    expect(response.status).toBe(status);
    expect(afterReply).toHaveLength(1);
  });
});
