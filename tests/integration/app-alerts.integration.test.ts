import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import Stripe from 'stripe';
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
import { POST as receiveFromStripe } from '@/app/api/stripe/webhook/route';
import { POST as receiveFromClerk } from '@/app/api/webhooks/clerk/route';
import { POST as receiveFromResend } from '@/app/api/webhooks/resend/route';
import * as schema from '@/db/schema';
import { createCheckoutSession } from '@/src/adapters/controllers/billing-controller';
import { setBookmark } from '@/src/adapters/controllers/bookmark-controller';
import {
  countAvailableQuestions,
  countAvailableQuestionsByStatus,
  startPracticeSession,
} from '@/src/adapters/controllers/practice-controller';
import { getNextQuestion } from '@/src/adapters/controllers/question-controller';
import { submitQuestionReport } from '@/src/adapters/controllers/question-feedback-controller';
import { getQuestionBySlug } from '@/src/adapters/controllers/question-view-controller';
import { getAttemptedQuestions } from '@/src/adapters/controllers/review-controller';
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
  createQuestion,
  createTag,
  createUser,
} from './helpers';

// Neither can be injected into the app's own reports: Clerk says here who is
// signed in, and Next keeps what is to run after the reply.
const { afterReply, clerk } = vi.hoisted(() => ({
  afterReply: [] as Array<() => Promise<void>>,
  clerk: {
    userId: 'user_signed_in' as string | null,
    getUser: async (_id: string): Promise<unknown> => {
      throw new Error('Clerk cannot be reached');
    },
  },
}));
const clerkOutOfReach = clerk.getUser;
vi.mock('@clerk/nextjs/server', () => ({
  auth: async () => ({ userId: clerk.userId }),
  clerkClient: async () => ({ users: { getUser: clerk.getUser } }),
}));
// A user without an email address, which our code refuses to store.
vi.mock('@clerk/nextjs/webhooks', () => ({
  verifyWebhook: async () => ({ type: 'user.updated', data: { id: 'user_1' } }),
}));
vi.mock('next/server', async (importActual) => ({
  ...(await importActual<typeof import('next/server')>()),
  after: (work: () => Promise<void>) => {
    afterReply.push(work);
  },
}));

const { db, sql } = createIntegrationDb();
const cleanup = createCleanupState();
const ORIGINAL_ENV = snapshotProcessEnv();

const ALERT_KINDS = [
  'page_request_refused',
  'page_request_refused.setBookmark',
  'page_request_failed',
  'page_request_failed.setBookmark',
  'page_shows_old_terms.createCheckoutSession',
  'webhook_failed.clerk',
  'webhook_failed.resend',
  'webhook_failed.stripe',
] as const;

beforeEach(async () => {
  // The app's own keys: an E2E run on this database leaves its counts there.
  const keys = ALERT_KINDS.map(
    (kind) => `${OPERATIONAL_ALERT_COOLDOWN_KEY_PREFIX}${kind}`,
  );
  await db
    .delete(schema.rateLimits)
    .where(inArray(schema.rateLimits.key, keys));
  cleanup.rateLimitKeys.push(...keys);
  // .env.test skips Clerk; these reports must ask who is signed in.
  process.env.NEXT_PUBLIC_SKIP_CLERK = 'false';
});

afterEach(async () => {
  afterReply.length = 0;
  clerk.userId = 'user_signed_in';
  clerk.getUser = clerkOutOfReach;
  restoreProcessEnv(ORIGINAL_ENV);
  await cleanupAfterEach(db, cleanup);
});

afterAll(async () => {
  await closeConnection(sql);
});

async function reply(): Promise<void> {
  for (const work of afterReply.splice(0)) await work();
}

/** What the app's own alerts have counted in the cooldown that servers share. */
async function alertsCounted(
  kind: (typeof ALERT_KINDS)[number],
): Promise<number> {
  const rows = await db
    .select({ count: schema.rateLimits.count })
    .from(schema.rateLimits)
    .where(
      eq(
        schema.rateLimits.key,
        `${OPERATIONAL_ALERT_COOLDOWN_KEY_PREFIX}${kind}`,
      ),
    );
  return rows.reduce((total, row) => total + row.count, 0);
}

/** Someone with an account, whom Clerk knows. */
async function signIn() {
  const learner = await createUser(db, cleanup);
  const [row] = await db
    .select({ clerkUserId: schema.users.clerkUserId })
    .from(schema.users)
    .where(eq(schema.users.id, learner.id));
  const clerkUserId = row?.clerkUserId ?? '';
  clerk.userId = clerkUserId;
  clerk.getUser = async () => ({
    id: clerkUserId,
    primaryEmailAddressId: 'idn_1',
    emailAddresses: [{ id: 'idn_1', emailAddress: learner.email }],
    updatedAt: Date.now(),
  });
  return { id: learner.id, clerkUserId };
}

// DEBT-559: every other test hands in a report of its own. These prove that
// the app's own reach the alerts that email the owner.
describe('a request that the server refuses', () => {
  it("counts one alert of its own in the app's shared cooldown, after the reply", async () => {
    await expect(
      setBookmark({ questionId: 'not-a-uuid', bookmarked: true }),
    ).resolves.toMatchObject({
      ok: false,
      error: {
        code: 'VALIDATION_ERROR',
        fieldErrors: { questionId: expect.any(Array) },
      },
    });
    expect(await alertsCounted('page_request_refused.setBookmark')).toBe(0);

    await reply();
    expect(await alertsCounted('page_request_refused.setBookmark')).toBe(1);
  });

  // Anyone can send a made-up request to a public page.
  it('alerts nobody when the visitor is not signed in', async () => {
    clerk.userId = null;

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

describe('a request that fails on our side', () => {
  it('counts an alert of its own, after the reply', async () => {
    // A learner who signs in for the first time is looked up at Clerk.
    clerk.userId = `user_${randomUUID().replaceAll('-', '')}`;

    await expect(
      setBookmark({ questionId: randomUUID(), bookmarked: true }),
    ).resolves.toEqual({
      ok: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal error' },
    });
    expect(await alertsCounted('page_request_failed.setBookmark')).toBe(0);

    await reply();
    expect(await alertsCounted('page_request_failed.setBookmark')).toBe(1);
    expect(await alertsCounted('page_request_failed')).toBe(1);
    expect(await alertsCounted('page_request_refused')).toBe(0);
  });

  // These take text. Five failures would use up the limit that they share, and
  // hide a real one.
  it.each([
    ['a NUL character', 'a\u0000b'],
    ['half of a surrogate pair', 'a\uD83D'],
  ])('is not one that a learner sends with %s', async (_case, text) => {
    const learner = await signIn();
    await db.insert(schema.stripeSubscriptions).values({
      userId: learner.id,
      stripeSubscriptionId: `sub_${randomUUID().replaceAll('-', '')}`,
      status: 'trialing',
      priceId: process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY ?? '',
      currentPeriodEnd: new Date(Date.now() + 60_000),
    });
    const slug = `it-app-alerts-${randomUUID()}`;
    const tag = await createTag(db, cleanup, { slug, kind: 'topic' });
    const question = await createQuestion(db, cleanup, {
      slug,
      status: 'published',
      difficulty: 'easy',
      tagIds: [tag.id],
    });
    const filters = { tagSlugs: [tag.slug, text], difficulties: [] };

    const replies = await Promise.all([
      countAvailableQuestions({ ...filters, statuses: [] }),
      countAvailableQuestionsByStatus(filters),
      startPracticeSession({ ...filters, mode: 'tutor', count: 1 }),
      getNextQuestion({ filters }),
      getQuestionBySlug({ slug: text }),
      getAttemptedQuestions({ limit: 1, offset: 0, tagSlug: text }),
      submitQuestionReport({
        questionId: question.id,
        category: 'other',
        comment: text,
      }),
    ]);

    expect(replies.map((reply) => !reply.ok && reply.error.code)).toEqual(
      Array.from({ length: 7 }, () => 'VALIDATION_ERROR'),
    );
  });
});

describe('terms that have changed', () => {
  it('count an alert only when the same learner meets them again', async () => {
    const learner = await signIn();
    cleanup.rateLimitKeys.push(
      `changed-offer:createCheckoutSession:${learner.clerkUserId}`,
    );
    // The learner has had no trial yet, and this page shows none.
    const subscribeUnderOldTerms = async () => {
      await expect(
        createCheckoutSession({
          plan: 'monthly',
          renewalOptIn: true,
          expectedOffer: {
            shownTo: learner.id,
            hasTrial: false,
            disclosureVersion: '2020-01-01',
          },
        }),
      ).resolves.toMatchObject({
        ok: false,
        error: { details: { reason: 'subscription_offer_changed' } },
      });
      await reply();
    };
    const kind = 'page_shows_old_terms.createCheckoutSession';

    await subscribeUnderOldTerms();
    expect(await alertsCounted(kind)).toBe(0);

    await subscribeUnderOldTerms();
    expect(await alertsCounted(kind)).toBe(1);
  });
});

describe('a webhook that fails on our side', () => {
  it('counts an alert when Stripe has signed an event that we cannot read', async () => {
    const payload = JSON.stringify({
      id: `evt_${randomUUID().replaceAll('-', '')}`,
      object: 'event',
      type: 'customer.subscription.updated',
      data: { object: {} },
    });
    const signature = new Stripe(
      process.env.STRIPE_SECRET_KEY ?? '',
    ).webhooks.generateTestHeaderString({
      payload,
      secret: process.env.STRIPE_WEBHOOK_SECRET ?? '',
    });
    cleanup.rateLimitKeys.push('webhook:stripe:198.51.100.59');

    const response = await receiveFromStripe(
      new Request('https://example.org/api/stripe/webhook', {
        method: 'POST',
        headers: {
          'stripe-signature': signature,
          'x-forwarded-for': '198.51.100.59',
        },
        body: payload,
      }),
    );
    await reply();

    expect(response.status).toBe(400);
    expect(await alertsCounted('webhook_failed.stripe')).toBe(1);
  });

  it('counts an alert when Clerk sends a user that we cannot store', async () => {
    const eventId = `msg_${randomUUID()}`;
    cleanup.rateLimitKeys.push('webhook:clerk:198.51.100.59');

    const response = await receiveFromClerk(
      new Request('https://example.org/api/webhooks/clerk', {
        method: 'POST',
        headers: { 'svix-id': eventId, 'x-forwarded-for': '198.51.100.59' },
        body: '{}',
      }),
    );
    await reply();
    await db
      .delete(schema.clerkEvents)
      .where(eq(schema.clerkEvents.id, eventId));

    expect(response.status).toBe(400);
    expect(await alertsCounted('webhook_failed.clerk')).toBe(1);
  });

  // .env.test has no Resend settings.
  it('counts an alert when a webhook is not configured', async () => {
    cleanup.rateLimitKeys.push('webhook:resend:198.51.100.59');

    const response = await receiveFromResend(
      new Request('https://example.org/api/webhooks/resend', {
        method: 'POST',
        headers: { 'x-forwarded-for': '198.51.100.59' },
        body: '{}',
      }),
    );
    await reply();

    expect(response.status).toBe(503);
    expect(await alertsCounted('webhook_failed.resend')).toBe(1);
  });
});
