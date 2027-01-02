// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { ApplicationError } from '@/src/application/errors';
import type {
  AuthGateway,
  RateLimiter,
} from '@/src/application/ports/gateways';
import {
  FakeAttemptRepository,
  FakeAuthGateway,
  FakeGetNextQuestionUseCase,
  FakeIdempotencyKeyRepository,
  FakeLogger,
  FakePracticeSessionRepository,
  FakeQuestionRepository,
  FakeRateLimiter,
  FakeSubmitAnswerUseCase,
  FakeSubscriptionRepository,
} from '@/src/application/test-helpers/fakes';
import { CheckEntitlementUseCase } from '@/src/application/use-cases/check-entitlement';
import type { GetNextQuestionOutput } from '@/src/application/use-cases/get-next-question';
import {
  SUBMIT_ANSWER_MAX_TIME_SPENT_SECONDS,
  type SubmitAnswerOutput,
  SubmitAnswerUseCase,
  type SubmitAnswerWriteTransaction,
} from '@/src/application/use-cases/submit-answer';
import { DAY_MS } from '@/src/domain/services/statistics';
import {
  createChoice,
  createPracticeSession,
  createQuestion,
  createSubscription,
  createUser,
} from '@/src/domain/test-helpers';
import {
  getNextQuestion,
  type QuestionControllerDeps,
  submitAnswer,
} from './question-controller';

type QuestionControllerTestDeps = QuestionControllerDeps & {
  getNextQuestionUseCase: FakeGetNextQuestionUseCase;
  submitAnswerUseCase: FakeSubmitAnswerUseCase;
  _fixtures: {
    userId: string;
  };
};

function passthroughSubmitTransaction(
  attempts: FakeAttemptRepository,
  sessions: FakePracticeSessionRepository,
): SubmitAnswerWriteTransaction {
  return async (fn) => fn({ attempts, sessions });
}

function createDeps(overrides?: {
  now?: Date;
  user?: ReturnType<typeof createUser> | null;
  authGateway?: AuthGateway;
  rateLimiter?: RateLimiter;
  isEntitled?: boolean;
  getNextQuestionOutput?: GetNextQuestionOutput;
  submitAnswerOutput?: SubmitAnswerOutput;
  getNextQuestionThrows?: unknown;
  submitAnswerThrows?: unknown;
}): QuestionControllerTestDeps {
  const user =
    overrides?.user === undefined
      ? createUser({
          email: 'user@example.com',
          createdAt: new Date('2026-02-01T00:00:00Z'),
          updatedAt: new Date('2026-02-01T00:00:00Z'),
        })
      : overrides.user;
  const userId = user?.id ?? crypto.randomUUID();

  const now = overrides?.now ?? new Date('2026-02-01T00:00:00Z');

  const authGateway: AuthGateway =
    overrides?.authGateway ?? new FakeAuthGateway(user);

  const subscriptionRepository = new FakeSubscriptionRepository(
    overrides?.isEntitled === false
      ? []
      : [
          createSubscription({
            userId,
            status: 'active',
            currentPeriodEnd: new Date('2026-12-31T00:00:00Z'),
          }),
        ],
  );

  const checkEntitlementUseCase = new CheckEntitlementUseCase(
    subscriptionRepository,
    () => now,
  );

  const idempotencyKeyRepository = new FakeIdempotencyKeyRepository(() => now);

  const getNextQuestionUseCase = new FakeGetNextQuestionUseCase(
    overrides?.getNextQuestionOutput ?? null,
    overrides?.getNextQuestionThrows,
  );

  const rateLimiter: RateLimiter =
    overrides?.rateLimiter ?? new FakeRateLimiter();

  const submitAnswerUseCase = new FakeSubmitAnswerUseCase(
    overrides?.submitAnswerOutput ?? {
      attemptId: '44444444-4444-4444-4444-444444444444',
      isCorrect: true,
      correctChoiceId: '55555555-5555-5555-5555-555555555555',
      explanationMd: 'Because...',
      referenceMd: null,
      choiceExplanations: [],
    },
    overrides?.submitAnswerThrows,
  );

  return {
    authGateway,
    logger: new FakeLogger(),
    rateLimiter,
    idempotencyKeyRepository,
    now: () => now,
    checkEntitlementUseCase,
    getNextQuestionUseCase,
    submitAnswerUseCase,
    _fixtures: {
      userId,
    },
  };
}

describe('question-controller', () => {
  describe('getNextQuestion', () => {
    it('returns VALIDATION_ERROR when input is invalid', async () => {
      const deps = createDeps();

      const result = await getNextQuestion({ sessionId: 'not-a-uuid' }, deps);

      expect(result).toMatchObject({
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          fieldErrors: { sessionId: expect.any(Array) },
        },
      });
    });

    it('returns UNAUTHENTICATED when unauthenticated', async () => {
      const deps = createDeps({
        authGateway: new FakeAuthGateway(null),
      });

      const result = await getNextQuestion(
        { filters: { tagSlugs: [], difficulties: [] } },
        deps,
      );

      expect(result).toMatchObject({
        ok: false,
        error: { code: 'UNAUTHENTICATED' },
      });
    });

    it('returns UNSUBSCRIBED when not entitled', async () => {
      const deps = createDeps({ isEntitled: false });

      const result = await getNextQuestion(
        { filters: { tagSlugs: [], difficulties: [] } },
        deps,
      );

      expect(result).toMatchObject({
        ok: false,
        error: { code: 'UNSUBSCRIBED' },
      });
      expect(deps.getNextQuestionUseCase.inputs).toEqual([]);
    });

    it('returns ok result when filters are provided', async () => {
      const deps = createDeps({ getNextQuestionOutput: null });

      const result = await getNextQuestion(
        { filters: { tagSlugs: [], difficulties: [] } },
        deps,
      );

      expect(result).toEqual({ ok: true, data: null });
      expect(deps.getNextQuestionUseCase.inputs).toEqual([
        {
          userId: deps._fixtures.userId,
          filters: { tagSlugs: [], difficulties: [], statuses: [] },
        },
      ]);
    });

    it('returns ok result when bookmarked status filter is provided', async () => {
      const deps = createDeps({ getNextQuestionOutput: null });

      const result = await getNextQuestion(
        {
          filters: {
            tagSlugs: [],
            difficulties: [],
            statuses: ['bookmarked'],
          },
        },
        deps,
      );

      expect(result).toEqual({ ok: true, data: null });
      expect(deps.getNextQuestionUseCase.inputs).toEqual([
        {
          userId: deps._fixtures.userId,
          filters: { tagSlugs: [], difficulties: [], statuses: ['bookmarked'] },
        },
      ]);
    });

    it('returns VALIDATION_ERROR when statuses include legacy marked', async () => {
      const deps = createDeps({ getNextQuestionOutput: null });

      const result = await getNextQuestion(
        {
          filters: {
            tagSlugs: [],
            difficulties: [],
            // @ts-expect-error The status is called `bookmarked`.
            statuses: ['marked'],
          },
        },
        deps,
      );

      expect(result).toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_ERROR' },
      });
      expect(deps.getNextQuestionUseCase.inputs).toEqual([]);
    });

    it('returns ok result when sessionId is provided', async () => {
      const questionId = crypto.randomUUID();
      const choiceId = crypto.randomUUID();
      const deps = createDeps({
        getNextQuestionOutput: {
          questionId,
          slug: 'q-1',
          stemMd: 'Stem',
          difficulty: 'easy',
          choices: [
            {
              id: choiceId,
              label: 'A',
              textMd: 'Choice',
              sortOrder: 1,
            },
          ],
          superseded: false,
          answerKeyChanged: false,
          session: null,
        },
      });

      const sessionId = '11111111-1111-1111-1111-111111111111';
      const result = await getNextQuestion({ sessionId }, deps);

      expect(result).toMatchObject({ ok: true, data: { questionId } });
      expect(deps.getNextQuestionUseCase.inputs).toEqual([
        { userId: deps._fixtures.userId, sessionId },
      ]);
    });

    it('forwards questionId when sessionId and questionId are provided', async () => {
      const deps = createDeps({ getNextQuestionOutput: null });
      const sessionId = '11111111-1111-1111-1111-111111111111';
      const questionId = '22222222-2222-2222-2222-222222222222';

      const result = await getNextQuestion({ sessionId, questionId }, deps);

      expect(result).toEqual({ ok: true, data: null });
      expect(deps.getNextQuestionUseCase.inputs).toEqual([
        { userId: deps._fixtures.userId, sessionId, questionId },
      ]);
    });

    it('returns NOT_FOUND when use case throws ApplicationError', async () => {
      const deps = createDeps({
        getNextQuestionThrows: new ApplicationError('NOT_FOUND', 'Not found'),
      });

      const result = await getNextQuestion(
        { filters: { tagSlugs: [], difficulties: [] } },
        deps,
      );

      expect(result).toEqual({
        ok: false,
        error: { code: 'NOT_FOUND', message: 'Not found' },
      });
    });
  });

  describe('submitAnswer', () => {
    it('returns VALIDATION_ERROR when input is invalid', async () => {
      const deps = createDeps();

      const result = await submitAnswer(
        { questionId: 'bad', choiceId: 'bad' },
        deps,
      );

      expect(result).toMatchObject({
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          fieldErrors: {
            questionId: expect.any(Array),
            choiceId: expect.any(Array),
          },
        },
      });
    });

    it('returns VALIDATION_ERROR when retrySessionId is provided without session_review origin', async () => {
      const deps = createDeps();

      const result = await submitAnswer(
        {
          questionId: '11111111-1111-1111-1111-111111111111',
          choiceId: '22222222-2222-2222-2222-222222222222',
          retryOfAttemptId: '44444444-4444-4444-4444-444444444444',
          retryOrigin: 'history',
          retrySessionId: '33333333-3333-3333-3333-333333333333',
        },
        deps,
      );

      expect(result).toMatchObject({
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          fieldErrors: {
            retrySessionId: expect.any(Array),
          },
        },
      });
    });

    it('returns VALIDATION_ERROR when retryOrigin=session_review is missing retrySessionId', async () => {
      const deps = createDeps();

      const result = await submitAnswer(
        {
          questionId: '11111111-1111-1111-1111-111111111111',
          choiceId: '22222222-2222-2222-2222-222222222222',
          retryOrigin: 'session_review',
        },
        deps,
      );

      expect(result).toMatchObject({
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
        },
      });
    });

    it('returns VALIDATION_ERROR when retry submissions include sessionId', async () => {
      const deps = createDeps();

      const result = await submitAnswer(
        {
          questionId: '11111111-1111-1111-1111-111111111111',
          choiceId: '22222222-2222-2222-2222-222222222222',
          sessionId: '33333333-3333-3333-3333-333333333333',
          retryOfAttemptId: '44444444-4444-4444-4444-444444444444',
          retryOrigin: 'history',
        },
        deps,
      );

      expect(result).toMatchObject({
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
        },
      });
      expect(deps.submitAnswerUseCase.inputs).toEqual([]);
    });

    it('returns UNSUBSCRIBED when not entitled', async () => {
      const deps = createDeps({ isEntitled: false });

      const result = await submitAnswer(
        {
          questionId: '11111111-1111-1111-1111-111111111111',
          choiceId: '22222222-2222-2222-2222-222222222222',
        },
        deps,
      );

      expect(result).toMatchObject({
        ok: false,
        error: { code: 'UNSUBSCRIBED' },
      });
      expect(deps.submitAnswerUseCase.inputs).toEqual([]);
    });

    it('returns RATE_LIMITED when rate limited', async () => {
      const deps = createDeps({
        rateLimiter: new FakeRateLimiter({
          success: false,
          limit: 120,
          remaining: 0,
          retryAfterSeconds: 60,
        }),
      });

      const result = await submitAnswer(
        {
          questionId: '11111111-1111-1111-1111-111111111111',
          choiceId: '22222222-2222-2222-2222-222222222222',
        },
        deps,
      );

      expect(result).toMatchObject({
        ok: false,
        error: { code: 'RATE_LIMITED' },
      });
      expect(deps.submitAnswerUseCase.inputs).toEqual([]);
    });

    it('returns ok result when use case succeeds', async () => {
      const deps = createDeps({
        submitAnswerOutput: {
          attemptId: '66666666-6666-6666-6666-666666666666',
          isCorrect: false,
          correctChoiceId: '77777777-7777-7777-7777-777777777777',
          explanationMd: null,
          referenceMd: null,
          choiceExplanations: [],
        },
      });

      const input = {
        questionId: '11111111-1111-1111-1111-111111111111',
        choiceId: '22222222-2222-2222-2222-222222222222',
        sessionId: '33333333-3333-3333-3333-333333333333',
      };

      const result = await submitAnswer(input, deps);

      expect(result).toEqual({
        ok: true,
        data: {
          attemptId: '66666666-6666-6666-6666-666666666666',
          isCorrect: false,
          correctChoiceId: '77777777-7777-7777-7777-777777777777',
          explanationMd: null,
          referenceMd: null,
          choiceExplanations: [],
        },
      });
      expect(deps.submitAnswerUseCase.inputs).toEqual([
        {
          userId: deps._fixtures.userId,
          questionId: input.questionId,
          choiceId: input.choiceId,
          sessionId: input.sessionId,
        },
      ]);
    });

    it('returns ok result when use case redacts isCorrect', async () => {
      const deps = createDeps({
        submitAnswerOutput: {
          attemptId: '66666666-6666-6666-6666-666666666666',
          isCorrect: null,
          correctChoiceId: null,
          explanationMd: null,
          referenceMd: null,
          choiceExplanations: [],
        },
      });

      const result = await submitAnswer(
        {
          questionId: '11111111-1111-1111-1111-111111111111',
          choiceId: '22222222-2222-2222-2222-222222222222',
          sessionId: '33333333-3333-3333-3333-333333333333',
        },
        deps,
      );

      expect(result).toEqual({
        ok: true,
        data: {
          attemptId: '66666666-6666-6666-6666-666666666666',
          isCorrect: null,
          correctChoiceId: null,
          explanationMd: null,
          referenceMd: null,
          choiceExplanations: [],
        },
      });
    });

    it('surfaces the use-case error when submitAnswer targets an active exam session', async () => {
      const questionId = '11111111-1111-1111-1111-111111111111';
      const choiceId = '22222222-2222-2222-2222-222222222222';
      const sessionId = '33333333-3333-3333-3333-333333333333';
      const question = createQuestion({
        id: questionId,
        status: 'published',
        choices: [
          createChoice({
            id: '44444444-4444-4444-4444-444444444444',
            questionId,
            label: 'A',
            isCorrect: false,
          }),
          createChoice({
            id: choiceId,
            questionId,
            label: 'B',
            isCorrect: true,
          }),
        ],
      });
      const attempts = new FakeAttemptRepository();
      const baseDeps = createDeps();
      const userId = baseDeps._fixtures.userId;
      const sessions = new FakePracticeSessionRepository([
        createPracticeSession({
          id: sessionId,
          userId,
          mode: 'exam',
          endedAt: null,
          questionIds: [questionId],
        }),
      ]);
      const deps: QuestionControllerDeps = {
        ...baseDeps,
        submitAnswerUseCase: new SubmitAnswerUseCase(
          new FakeQuestionRepository([question]),
          attempts,
          sessions,
          new FakeLogger(),
          passthroughSubmitTransaction(attempts, sessions),
        ),
      };

      const result = await submitAnswer(
        { questionId, choiceId, sessionId },
        deps,
      );

      expect(result).toEqual({
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Per-question submit is not available in exam mode',
        },
      });
    });

    it('passes retry provenance fields to the use case when provided', async () => {
      const deps = createDeps();

      const input = {
        questionId: '11111111-1111-1111-1111-111111111111',
        choiceId: '22222222-2222-2222-2222-222222222222',
        retryOfAttemptId: '44444444-4444-4444-4444-444444444444',
        retryOrigin: 'bookmarks' as const,
      };

      const result = await submitAnswer(input, deps);

      expect(result).toMatchObject({ ok: true });
      expect(deps.submitAnswerUseCase.inputs[0]).toMatchObject({
        userId: deps._fixtures.userId,
        questionId: input.questionId,
        choiceId: input.choiceId,
        retryOfAttemptId: input.retryOfAttemptId,
        retryOrigin: input.retryOrigin,
      });
    });

    it('returns ok result when timeSpentSeconds is provided', async () => {
      const deps = createDeps();

      const input = {
        questionId: '11111111-1111-1111-1111-111111111111',
        choiceId: '22222222-2222-2222-2222-222222222222',
        timeSpentSeconds: 15,
      };

      await submitAnswer(input, deps);

      expect(deps.submitAnswerUseCase.inputs[0]).toMatchObject({
        userId: deps._fixtures.userId,
        questionId: input.questionId,
        choiceId: input.choiceId,
        timeSpentSeconds: 15,
      });
    });

    it('keeps successful submissions idempotent when idempotencyKey is reused', async () => {
      const deps = createDeps();

      const input = {
        questionId: '11111111-1111-1111-1111-111111111111',
        choiceId: '22222222-2222-2222-2222-222222222222',
        idempotencyKey: '33333333-3333-3333-3333-333333333333',
      };

      const first = await submitAnswer(input, deps);
      const second = await submitAnswer(input, deps);

      expect(first).toEqual({
        ok: true,
        data: {
          attemptId: '44444444-4444-4444-4444-444444444444',
          isCorrect: true,
          correctChoiceId: '55555555-5555-5555-5555-555555555555',
          explanationMd: 'Because...',
          referenceMd: null,
          choiceExplanations: [],
        },
      });
      expect(second).toEqual(first);
      expect(deps.submitAnswerUseCase.inputs).toHaveLength(1);
    });

    it('keeps referenceMd when idempotencyKey is reused', async () => {
      const deps = createDeps({
        submitAnswerOutput: {
          attemptId: '44444444-4444-4444-4444-444444444444',
          isCorrect: true,
          correctChoiceId: '55555555-5555-5555-5555-555555555555',
          explanationMd: 'Because...',
          referenceMd: 'Anton RF et al. JAMA. 2006;295(17):2003-2017.',
          choiceExplanations: [],
        },
      });

      const input = {
        questionId: '11111111-1111-1111-1111-111111111111',
        choiceId: '22222222-2222-2222-2222-222222222222',
        idempotencyKey: '33333333-3333-3333-3333-333333333333',
      };

      const first = await submitAnswer(input, deps);
      const second = await submitAnswer(input, deps);

      expect(first).toEqual({
        ok: true,
        data: {
          attemptId: '44444444-4444-4444-4444-444444444444',
          isCorrect: true,
          correctChoiceId: '55555555-5555-5555-5555-555555555555',
          explanationMd: 'Because...',
          referenceMd: 'Anton RF et al. JAMA. 2006;295(17):2003-2017.',
          choiceExplanations: [],
        },
      });
      expect(second).toEqual(first);
      expect(deps.submitAnswerUseCase.inputs).toHaveLength(1);
    });

    it('uses the injected clock for idempotency expiry timestamps', async () => {
      const now = new Date('2026-02-10T08:00:00.000Z');
      const deps = createDeps({ now });
      const idempotencyKey = '33333333-3333-3333-3333-333333333333';

      await submitAnswer(
        {
          questionId: '11111111-1111-1111-1111-111111111111',
          choiceId: '22222222-2222-2222-2222-222222222222',
          idempotencyKey,
        },
        deps,
      );

      const record = await deps.idempotencyKeyRepository.find(
        deps._fixtures.userId,
        'question:submitAnswer',
        idempotencyKey,
      );

      expect(record).not.toBeNull();
      expect(record?.expiresAt.getTime()).toBe(now.getTime() + DAY_MS);
    });

    it('returns VALIDATION_ERROR when timeSpentSeconds is negative', async () => {
      const deps = createDeps();

      const result = await submitAnswer(
        {
          questionId: '11111111-1111-1111-1111-111111111111',
          choiceId: '22222222-2222-2222-2222-222222222222',
          timeSpentSeconds: -1,
        },
        deps,
      );

      expect(result).toMatchObject({
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          fieldErrors: { timeSpentSeconds: expect.any(Array) },
        },
      });
    });

    it('passes a time over a day to the use case (BUG-371)', async () => {
      const deps = createDeps();

      const result = await submitAnswer(
        {
          questionId: '11111111-1111-1111-1111-111111111111',
          choiceId: '22222222-2222-2222-2222-222222222222',
          timeSpentSeconds: SUBMIT_ANSWER_MAX_TIME_SPENT_SECONDS + 1,
        },
        deps,
      );

      expect(result).toMatchObject({ ok: true });
      expect(deps.submitAnswerUseCase.inputs[0]).toMatchObject({
        timeSpentSeconds: SUBMIT_ANSWER_MAX_TIME_SPENT_SECONDS + 1,
      });
    });

    it('returns VALIDATION_ERROR when timeSpentSeconds is fractional', async () => {
      const deps = createDeps();

      const result = await submitAnswer(
        {
          questionId: '11111111-1111-1111-1111-111111111111',
          choiceId: '22222222-2222-2222-2222-222222222222',
          timeSpentSeconds: 1.5,
        },
        deps,
      );

      expect(result).toMatchObject({
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          fieldErrors: { timeSpentSeconds: expect.any(Array) },
        },
      });
      expect(deps.submitAnswerUseCase.inputs).toEqual([]);
    });

    it('returns NOT_FOUND when use case throws ApplicationError', async () => {
      const deps = createDeps({
        submitAnswerThrows: new ApplicationError(
          'NOT_FOUND',
          'Question not found',
        ),
      });

      const result = await submitAnswer(
        {
          questionId: '11111111-1111-1111-1111-111111111111',
          choiceId: '22222222-2222-2222-2222-222222222222',
        },
        deps,
      );

      expect(result).toEqual({
        ok: false,
        error: { code: 'NOT_FOUND', message: 'Question not found' },
      });
    });
  });
});
