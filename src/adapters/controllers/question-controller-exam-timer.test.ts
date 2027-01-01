import { describe, expect, it } from 'vitest';
import {
  FakeAuthGateway,
  FakeCheckEntitlementUseCase,
  FakeGetNextQuestionUseCase,
  FakeIdempotencyKeyRepository,
  FakeLogger,
  FakeRateLimiter,
  FakeSubmitAnswerUseCase,
} from '@/src/application/test-helpers/fakes';
import type { GetNextQuestionOutput } from '@/src/application/use-cases/get-next-question';
import { createUser } from '@/src/domain/test-helpers';
import type { QuestionControllerDeps } from './question-controller';
import { getNextQuestion, getSessionQuestion } from './question-controller';

const sessionId = '11111111-1111-1111-1111-111111111111';

function createActiveQuestion(
  deadlineAt: string | null,
): GetNextQuestionOutput {
  const questionId = crypto.randomUUID();
  const choiceId = crypto.randomUUID();

  return {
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
    session: {
      sessionId,
      mode: deadlineAt ? 'exam' : 'tutor',
      deadlineAt,
      remainingMs: deadlineAt ? 72_000 : null,
      index: 0,
      total: 2,
      isMarkedForReview: false,
      latestSelectedChoiceId: null,
      latestIsCorrect: null,
      draftSelectedChoiceId: null,
      draftCumulativeMs: 0,
    },
  };
}

function createDeps(
  getNextQuestionOutput: GetNextQuestionOutput,
): QuestionControllerDeps {
  return {
    authGateway: new FakeAuthGateway(createUser()),
    logger: new FakeLogger(),
    rateLimiter: new FakeRateLimiter(),
    idempotencyKeyRepository: new FakeIdempotencyKeyRepository(),
    now: () => new Date('2026-05-22T12:00:00Z'),
    checkEntitlementUseCase: new FakeCheckEntitlementUseCase({
      isEntitled: true,
      reason: null,
      subscriptionStatus: 'active',
      hasActiveSubscriptionPeriod: true,
    }),
    getNextQuestionUseCase: new FakeGetNextQuestionUseCase(
      getNextQuestionOutput,
    ),
    submitAnswerUseCase: new FakeSubmitAnswerUseCase({
      attemptId: '44444444-4444-4444-4444-444444444444',
      isCorrect: true,
      correctChoiceId: '55555555-5555-5555-5555-555555555555',
      explanationMd: 'Because...',
      referenceMd: null,
      choiceExplanations: [],
    }),
  };
}

describe('question-controller exam timer payloads', () => {
  it('returns deadlineAt in active exam session payloads', async () => {
    const deadlineAt = '2026-05-22T12:02:24.000Z';

    const result = await getNextQuestion(
      { sessionId },
      createDeps(createActiveQuestion(deadlineAt)),
    );

    expect(result).toMatchObject({
      ok: true,
      data: {
        session: {
          mode: 'exam',
          deadlineAt,
          remainingMs: deadlineAt ? 72_000 : null,
        },
      },
    });
  });

  it('returns null deadlineAt in active tutor session payloads', async () => {
    const result = await getNextQuestion(
      { sessionId },
      createDeps(createActiveQuestion(null)),
    );

    expect(result).toMatchObject({
      ok: true,
      data: {
        session: {
          mode: 'tutor',
          deadlineAt: null,
          remainingMs: null,
        },
      },
    });
  });
});

describe('getSessionQuestion', () => {
  it('forwards only the signed-in learner and session target to the staged read', async () => {
    const user = createUser();
    const reader = new FakeGetNextQuestionUseCase(null);
    const deps = {
      ...createDeps(null),
      authGateway: new FakeAuthGateway(user),
      getNextQuestionUseCase: reader,
    };
    const request = {
      sessionId: crypto.randomUUID(),
      questionId: crypto.randomUUID(),
      fromIndex: 0,
    };
    const result = await getSessionQuestion(request, deps);
    expect(result).toEqual({
      ok: true,
      data: { stage: 'over', mode: 'exam' },
    });
    expect(deps.getNextQuestionUseCase.session.inputs).toEqual([
      { userId: user.id, ...request },
    ]);
    expect(deps.getNextQuestionUseCase.inputs).toEqual([]);
  });

  it('requires a session and the same entitlement as the original question read', async () => {
    const reader = new FakeGetNextQuestionUseCase(null);
    const deps = { ...createDeps(null), getNextQuestionUseCase: reader };
    for (const invalid of [
      { filters: {} },
      { sessionId, filters: {} },
      { sessionId, fromIndex: -1 },
      { sessionId, userId: crypto.randomUUID() },
    ]) {
      await expect(
        // @ts-expect-error A browser can still send each of these.
        getSessionQuestion(invalid, deps),
      ).resolves.toMatchObject({
        ok: false,
        error: { code: 'VALIDATION_ERROR' },
      });
    }
    await expect(
      getSessionQuestion(
        { sessionId },
        { ...deps, authGateway: new FakeAuthGateway(null) },
      ),
    ).resolves.toMatchObject({ ok: false, error: { code: 'UNAUTHENTICATED' } });
    await expect(
      getSessionQuestion(
        { sessionId },
        {
          ...deps,
          checkEntitlementUseCase: new FakeCheckEntitlementUseCase({
            isEntitled: false,
            reason: 'subscription_required',
            subscriptionStatus: null,
            hasActiveSubscriptionPeriod: false,
          }),
        },
      ),
    ).resolves.toMatchObject({ ok: false, error: { code: 'UNSUBSCRIBED' } });
    expect(reader.session.inputs).toEqual([]);
    expect(reader.inputs).toEqual([]);
  });
});
