import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '@/db/schema';
import { createContainer } from '@/lib/container';
import { env } from '@/lib/env';
import {
  countAvailableQuestionsByStatus,
  getPracticeSessionReview,
  saveExamDraftAnswer,
} from '@/src/adapters/controllers/practice-controller';
import {
  getNextQuestion,
  submitAnswer,
} from '@/src/adapters/controllers/question-controller';
import { getQuestionRating } from '@/src/adapters/controllers/question-feedback-controller';
import { ClerkAuthGateway } from '@/src/adapters/gateways/clerk-auth-gateway';
import {
  DrizzleDeletedClerkUserRepository,
  DrizzlePracticeSessionRepository,
  DrizzleQuestionRepository,
  DrizzleUserRepository,
} from '@/src/adapters/repositories';
import { FakeLogger } from '@/src/application/test-helpers/fakes';
import type { PracticeMode } from '@/src/domain/value-objects';
import {
  addCurrentRevision,
  cleanupAfterEach,
  closeConnection,
  createCleanupState,
  createIntegrationDb,
  createQuestion,
} from './helpers';

// BUG-398: what the practice pages' actions may ask of the database. Each
// learner repeats these all through a session, so a statement added here is
// added to every answer. A failure means a change made one of them dearer:
// look for a read the action can share or drop before raising its budget.
const statements: string[] = [];
const { db, sql } = createIntegrationDb({
  onStatement: (statement) => {
    statements.push(statement);
  },
});
const cleanup = createCleanupState();

const DAY_MS = 24 * 60 * 60 * 1000;

beforeEach(async () => {
  // A connection's first statement also makes the driver read the server's
  // types, so open it outside every count.
  await sql`select 1`;
});

afterEach(async () => {
  await cleanupAfterEach(db, cleanup);
});

afterAll(async () => {
  await closeConnection(sql);
});

async function statementsOf<T>(run: () => Promise<T>) {
  statements.length = 0;
  const result = await run();
  return { result, sent: [...statements] };
}

async function createItems(count: number) {
  const items = [];
  for (let index = 0; index < count; index += 1) {
    const question = await createQuestion(db, cleanup, {
      slug: `it-budget-${randomUUID()}`,
      status: 'published',
      difficulty: 'easy',
    });
    items.push({
      questionId: question.id,
      questionRevisionId: question.revisionId,
      correctChoiceId: question.correctChoiceId,
    });
  }
  return items;
}

async function createLearner() {
  const clerkUserId = `user_${randomUUID().replaceAll('-', '')}`;
  const [user] = await db
    .insert(schema.users)
    .values({ email: `it-${randomUUID()}@example.com`, clerkUserId })
    .returning({ id: schema.users.id });
  if (!user) throw new Error('Failed to insert user');
  cleanup.userIds.push(user.id);
  cleanup.rateLimitKeys.push(
    `question:submitAnswer:${user.id}`,
    `practice:saveExamDraftAnswer:${user.id}`,
  );
  await db.insert(schema.stripeSubscriptions).values({
    userId: user.id,
    stripeSubscriptionId: `sub_${randomUUID()}`,
    status: 'active',
    priceId: env.NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY,
    currentPeriodEnd: new Date(Date.now() + 30 * DAY_MS),
  });

  // The app's own wiring, with only Clerk's session answered here.
  const container = createContainer({
    primitives: { db, env },
    gateways: {
      createAuthGateway: () =>
        new ClerkAuthGateway({
          userRepository: new DrizzleUserRepository(db),
          deletedClerkUsers: new DrizzleDeletedClerkUserRepository(db),
          getSessionClerkUserId: async () => clerkUserId,
          getClerkUserById: async () => {
            throw new Error('A signed-in learner needs no Clerk call');
          },
          logger: new FakeLogger(),
        }),
    },
  });
  return {
    userId: user.id,
    practice: container.createPracticeControllerDeps(),
    question: container.createQuestionControllerDeps(),
    feedback: container.createQuestionFeedbackControllerDeps(),
  };
}

async function startSession(mode: PracticeMode, questionCount: number) {
  const learner = await createLearner();
  const items = await createItems(questionCount);
  const session = await new DrizzlePracticeSessionRepository(db).create({
    userId: learner.userId,
    mode,
    paramsJson: {
      count: questionCount,
      tagSlugs: [],
      difficulties: [],
      questionIds: items.map((item) => item.questionId),
    },
  });
  const [first] = items;
  if (!first) throw new Error('A session needs a question');
  return { ...learner, sessionId: session.id, first };
}

describe('what a practice action costs the database (BUG-398)', () => {
  it.each([3, 12])(
    'keeps each tutor action within its budget in a session of %i questions',
    async (questionCount) => {
      const { practice, question, feedback, sessionId, first } =
        await startSession('tutor', questionCount);

      const next = await statementsOf(() =>
        getNextQuestion({ sessionId }, question),
      );
      const buttons = await statementsOf(() =>
        getPracticeSessionReview({ sessionId }, practice),
      );
      const answer = await statementsOf(() =>
        submitAnswer(
          {
            questionId: first.questionId,
            choiceId: first.correctChoiceId,
            sessionId,
            idempotencyKey: randomUUID(),
          },
          question,
        ),
      );

      const rating = await statementsOf(() =>
        getQuestionRating({ questionId: first.questionId }, feedback),
      );

      expect(
        [next, buttons, answer, rating].map(({ result }) => result.ok),
      ).toEqual([true, true, true, true]);
      expect(next.sent.length).toBeLessThanOrEqual(9);
      expect(buttons.sent.length).toBeLessThanOrEqual(9);
      // One of these prunes expired rate limits, on a window's first answer.
      expect(answer.sent.length).toBeLessThanOrEqual(21);
      expect(rating.sent.length).toBeLessThanOrEqual(5);
    },
  );

  it.each([3, 12])(
    'keeps saving an exam choice within its budget in a session of %i questions',
    async (questionCount) => {
      const { practice, sessionId, first } = await startSession(
        'exam',
        questionCount,
      );

      const { result, sent } = await statementsOf(() =>
        saveExamDraftAnswer(
          {
            sessionId,
            questionId: first.questionId,
            selectedChoiceId: first.correctChoiceId,
            cumulativeMs: 1_000,
          },
          practice,
        ),
      );

      expect(result.ok).toBe(true);
      // One of these prunes expired rate limits, on a window's first save.
      expect(sent.length).toBeLessThanOrEqual(15);
    },
  );

  it('keeps each Quick Practice action within its budget', async () => {
    const { question } = await createLearner();
    const [first] = await createItems(1);
    if (!first) throw new Error('A question is needed');

    const next = await statementsOf(() =>
      getNextQuestion(
        { filters: { tagSlugs: [], difficulties: [] } },
        question,
      ),
    );
    const answer = await statementsOf(() =>
      submitAnswer(
        {
          questionId: first.questionId,
          choiceId: first.correctChoiceId,
          idempotencyKey: randomUUID(),
        },
        question,
      ),
    );

    expect([next, answer].map(({ result }) => result.ok)).toEqual([true, true]);
    expect(next.sent.length).toBeLessThanOrEqual(6);
    // One of these prunes expired rate limits, on a window's first answer.
    expect(answer.sent.length).toBeLessThanOrEqual(10);
  });

  it("counts Quick Practice's three statuses within the budget of one count", async () => {
    const { practice } = await createLearner();

    const { result, sent } = await statementsOf(() =>
      countAvailableQuestionsByStatus(
        { tagSlugs: [], difficulties: [] },
        practice,
      ),
    );

    expect(result.ok).toBe(true);
    expect(sent.length).toBeLessThanOrEqual(4);
  });
});

describe('what a session question read costs the database (BUG-398)', () => {
  it('reads items bound to current revisions in one statement, and superseded ones in one more', async () => {
    const [kept, revised] = await createItems(2);
    if (!kept || !revised) throw new Error('Two questions are needed');
    const repository = new DrizzleQuestionRepository(db);

    const current = await statementsOf(() =>
      repository.findByIdsForSession([kept, revised]),
    );
    await addCurrentRevision(db, revised.questionId);
    const superseded = await statementsOf(() =>
      repository.findByIdsForSession([kept, revised]),
    );

    expect(current.sent).toHaveLength(1);
    expect(superseded.sent).toHaveLength(2);
    expect(superseded.result.map((question) => question.revisionId)).toEqual([
      kept.questionRevisionId,
      revised.questionRevisionId,
    ]);
  });

  it('outlines a session in one statement that reads no choice, explanation or tag', async () => {
    const items = await createItems(3);
    const repository = new DrizzleQuestionRepository(db);

    const { result, sent } = await statementsOf(() =>
      repository.findOutlinesForSession(items),
    );

    expect(result).toHaveLength(3);
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toMatch(
      /"choices"|"explanation_md"|"question_tags"|"tags"/,
    );
  });
});
