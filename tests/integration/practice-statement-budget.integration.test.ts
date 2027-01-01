import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as schema from '@/db/schema';
import { createContainer } from '@/lib/container';
import { env } from '@/lib/env';
import {
  countAvailableQuestionsByStatus,
  endPracticeSession,
  finalizeExamAnswers,
  getPracticeSessionReview,
  getPracticeSessionSummary,
  saveExamDraftAnswer,
} from '@/src/adapters/controllers/practice-controller';
import {
  getNextQuestion,
  getSessionQuestion,
  submitAnswer,
} from '@/src/adapters/controllers/question-controller';
import { getQuestionRating } from '@/src/adapters/controllers/question-feedback-controller';
import { ClerkAuthGateway } from '@/src/adapters/gateways/clerk-auth-gateway';
import {
  DrizzleAttemptRepository,
  DrizzleDeletedClerkUserRepository,
  DrizzlePracticeSessionRepository,
  DrizzleQuestionRepository,
  DrizzleUserRepository,
} from '@/src/adapters/repositories';
import { FakeLogger } from '@/src/application/test-helpers/fakes';
import { answeredOutcome, type PracticeMode } from '@/src/domain/value-objects';
import {
  addCurrentRevision,
  cleanupAfterEach,
  closeConnection,
  createCleanupState,
  createIntegrationDb,
  createQuestion,
  createTag,
} from './helpers';
import {
  reviseQuestion,
  setQuestionState,
} from './question-state-test-helpers';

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

async function createItems(count: number, tagIds: string[] = []) {
  const items = [];
  for (let index = 0; index < count; index += 1) {
    const question = await createQuestion(db, cleanup, {
      slug: `it-budget-${randomUUID()}`,
      status: 'published',
      difficulty: 'easy',
      tagIds,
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
    `practice:endPracticeSession:${user.id}`,
    `practice:finalizeExamAnswers:${user.id}`,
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

type Content = 'current' | 'mixed';
async function startSession(
  mode: PracticeMode,
  questionCount: number,
  content: Content,
) {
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
  const [first, second] = items;
  if (!first || !second) throw new Error('Two session items are needed');
  if (content === 'mixed') {
    // The first item stays bound to its original answer. The navigator also
    // has to classify the unavailable second item.
    await addCurrentRevision(db, first.questionId);
    await setQuestionState(
      db,
      { id: second.questionId, revisionId: second.questionRevisionId },
      'retired',
    );
  }
  return { ...learner, sessionId: session.id, first, items };
}

type Item = Awaited<ReturnType<typeof createItems>>[number];

function expectQuestion(result: unknown, item: Item, superseded: boolean) {
  expect(result).toMatchObject({
    ok: true,
    data: {
      questionId: item.questionId,
      superseded,
      choices: expect.arrayContaining([
        expect.objectContaining({ id: item.correctChoiceId }),
      ]),
    },
  });
}

function expectAnswer(result: unknown, item: Item) {
  expect(result).toMatchObject({
    ok: true,
    data: { isCorrect: true, correctChoiceId: item.correctChoiceId },
  });
}

async function tutorActionCosts(questionCount: number, content: Content) {
  const { practice, question, feedback, sessionId, first } = await startSession(
    'tutor',
    questionCount,
    content,
  );

  const next = await statementsOf(() =>
    getNextQuestion({ sessionId }, question),
  );
  expectQuestion(next.result, first, content === 'mixed');
  // A page opened before the deployment still uses getNextQuestion.
  // Both actions select the same item within the same statement budget.
  const stage = await statementsOf(() =>
    getSessionQuestion({ sessionId }, question),
  );
  if (!next.result.ok) throw new Error('Expected an active session question');
  expect(stage.result).toEqual({
    ok: true,
    data: { stage: 'question', item: next.result.data },
  });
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

  expect(buttons.result).toMatchObject({
    ok: true,
    data: {
      sessionId,
      totalCount: questionCount,
      rows: expect.any(Array),
    },
  });
  if (buttons.result.ok) {
    expect(buttons.result.data.rows).toHaveLength(questionCount);
    expect(buttons.result.data.rows[0]).toMatchObject({
      questionId: first.questionId,
      isAvailable: true,
    });
    expect(buttons.result.data.rows[1]?.availability).toBe(
      content === 'mixed' ? 'retired' : 'available',
    );
  }
  expectAnswer(answer.result, first);
  expect(rating.result).toEqual({ ok: true, data: { rating: null } });
  return {
    next: next.sent.length,
    stage: stage.sent.length,
    buttons: buttons.sent.length,
    answer: answer.sent.length,
    rating: rating.sent.length,
  };
}

async function examSaveCost(questionCount: number, content: Content) {
  const { practice, sessionId, first } = await startSession(
    'exam',
    questionCount,
    content,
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

  expect(result).toMatchObject({
    ok: true,
    data: {
      questionId: first.questionId,
      draftSelectedChoiceId: first.correctChoiceId,
      draftCumulativeMs: 1_000,
    },
  });
  return sent.length;
}

describe('what a practice action costs the database (BUG-398)', () => {
  // The ordinary path must stay within its own limits. A mixed session can
  // read a superseded revision, compare keys and classify unavailable items.
  const cases = [
    { content: 'current', next: 9, buttons: 9, answer: 21, save: 15 },
    { content: 'mixed', next: 10, buttons: 12, answer: 22, save: 16 },
  ] as const;

  it.each(cases)(
    'bounds tutor actions for $content content independently of session length',
    async (budget) => {
      const short = await tutorActionCosts(3, budget.content);
      const long = await tutorActionCosts(12, budget.content);
      expect(long).toEqual(short);
      expect(long.next).toBeLessThanOrEqual(budget.next);
      expect(long.stage).toBeLessThanOrEqual(budget.next);
      expect(long.buttons).toBeLessThanOrEqual(budget.buttons);
      // Includes pruning expired rate limits on a window's first answer.
      expect(long.answer).toBeLessThanOrEqual(budget.answer);
      expect(long.rating).toBeLessThanOrEqual(5);
    },
  );

  it.each(cases)(
    'bounds exam saves for $content content independently of session length',
    async (budget) => {
      const short = await examSaveCost(3, budget.content);
      const long = await examSaveCost(12, budget.content);
      expect(long).toBe(short);
      expect(long).toBeLessThanOrEqual(budget.save);
    },
  );

  it('keeps the four requests of a Quick Practice question within their budgets', async () => {
    const { practice, question, feedback, userId } = await createLearner();
    // Isolate the candidate set even on a seeded database.
    const tag = await createTag(db, cleanup, {
      slug: `it-budget-${randomUUID()}`,
      kind: 'topic',
    });
    const [first] = await createItems(1, [tag.id]);
    if (!first) throw new Error('A question is needed');
    // Distinct badge counts catch a transposition between the repository
    // and the controller. Only the first question is unanswered.
    const missed = await createQuestion(db, cleanup, {
      slug: `it-budget-missed-${randomUUID()}`,
      status: 'published',
      difficulty: 'easy',
      tagIds: [tag.id],
    });
    await new DrizzleAttemptRepository(db).insert({
      userId,
      questionId: missed.id,
      questionRevisionId: missed.revisionId,
      practiceSessionId: null,
      outcome: answeredOutcome(missed.incorrectChoiceId),
      isCorrect: false,
      timeSpentSeconds: 10,
    });
    await db.insert(schema.bookmarks).values([
      { userId, questionId: first.questionId },
      { userId, questionId: missed.id },
    ]);
    const filters = { tagSlugs: [tag.slug], difficulties: [] };

    const next = await statementsOf(() =>
      getNextQuestion(
        { filters: { ...filters, statuses: ['unanswered'] } },
        question,
      ),
    );
    expectQuestion(next.result, first, false);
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
    const rating = await statementsOf(() =>
      getQuestionRating({ questionId: first.questionId }, feedback),
    );
    const badges = await statementsOf(() =>
      countAvailableQuestionsByStatus(filters, practice),
    );

    expectAnswer(answer.result, first);
    expect(rating.result).toEqual({ ok: true, data: { rating: null } });
    expect(badges.result).toEqual({
      ok: true,
      data: { counts: { unanswered: 0, incorrect: 1, bookmarked: 2 } },
    });
    expect(next.sent.length).toBeLessThanOrEqual(6);
    // One of these prunes expired rate limits, on a window's first answer.
    expect(answer.sent.length).toBeLessThanOrEqual(10);
    expect(rating.sent.length).toBeLessThanOrEqual(5);
    expect(badges.sent.length).toBeLessThanOrEqual(4);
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

  it('batches key comparisons and availability for multiple changed questions', async () => {
    const items = await createItems(4);
    const [corrected, reworded, retired, held] = items;
    if (!corrected || !reworded || !retired || !held) {
      throw new Error('Four session items are needed');
    }
    await reviseQuestion(db, { id: corrected.questionId }, 'key text');
    await reviseQuestion(db, { id: reworded.questionId }, 'stem');
    await setQuestionState(
      db,
      { id: retired.questionId, revisionId: retired.questionRevisionId },
      'retired',
    );
    await setQuestionState(
      db,
      { id: held.questionId, revisionId: held.questionRevisionId },
      'under_review',
    );
    const repository = new DrizzleQuestionRepository(db);
    const { result, sent } = await statementsOf(() =>
      repository.findOutlinesForSession(items),
    );
    expect(result).toMatchObject([
      { id: corrected.questionId, answerKeyChanged: true },
      { id: reworded.questionId, answerKeyChanged: false },
      { id: retired.questionId, availability: 'retired' },
      { id: held.questionId, availability: 'under_review' },
    ]);
    expect(sent.length).toBeLessThanOrEqual(4);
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

describe('practice sessions across deployments', () => {
  it.each(['tutor', 'exam'] as const)(
    'keeps earlier %s pages working through the last answer and completion',
    async (mode) => {
      const { practice, question, sessionId, items } = await startSession(
        mode,
        2,
        'current',
      );
      // A tab running the old summary-first loader depends on this refusal.
      await expect(
        getPracticeSessionSummary({ sessionId }, practice),
      ).resolves.toEqual({
        ok: false,
        error: { code: 'CONFLICT', message: 'Practice session has not ended' },
      });
      for (const item of items) {
        const result =
          mode === 'tutor'
            ? await submitAnswer(
                {
                  sessionId,
                  questionId: item.questionId,
                  choiceId: item.correctChoiceId,
                  idempotencyKey: randomUUID(),
                },
                question,
              )
            : await saveExamDraftAnswer(
                {
                  sessionId,
                  questionId: item.questionId,
                  selectedChoiceId: item.correctChoiceId,
                  cumulativeMs: 1000,
                },
                practice,
              );
        expect(result.ok).toBe(true);
      }
      await expect(getNextQuestion({ sessionId }, question)).resolves.toEqual({
        ok: true,
        data: null,
      });
      await expect(
        getSessionQuestion({ sessionId }, question),
      ).resolves.toEqual({ ok: true, data: { stage: 'all-answered', mode } });
      const finish = mode === 'exam' ? finalizeExamAnswers : endPracticeSession;
      await expect(
        finish({ sessionId, idempotencyKey: randomUUID() }, practice),
      ).resolves.toMatchObject({
        ok: true,
        data: { sessionId, mode, totals: { answered: 2 } },
      });
      await expect(getNextQuestion({ sessionId }, question)).resolves.toEqual({
        ok: false,
        error: {
          code: 'CONFLICT',
          message: 'Practice session already ended',
          details: { reason: 'practice_session_already_ended' },
        },
      });
      await expect(
        getSessionQuestion({ sessionId }, question),
      ).resolves.toEqual({ ok: true, data: { stage: 'over', mode } });
    },
  );
});
