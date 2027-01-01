import { describe, expect, it } from 'vitest';
import {
  ApplicationError,
  PracticeSessionConflictReasons,
  practiceSessionAlreadyEndedError,
  practiceSessionStateChangedConcurrentlyError,
} from '@/src/application/errors';
import {
  ANSWERED_AT,
  createChoice,
  createPracticeSession,
  createQuestion,
  createQuestionState,
  createTestDeps,
  SESSION_ID,
  USER_ID,
} from '../test-helpers/get-next-question-test-helpers';

const input = { userId: USER_ID, sessionId: SESSION_ID };
const startedAt = new Date('2026-01-30T23:59:30Z');
const now = () => ANSWERED_AT;
const expired = () => new Date('2026-01-31T00:00:42Z');
function makeQuestion() {
  return createQuestion({
    id: 'q1',
    choices: [
      createChoice({ id: 'c1', questionId: 'q1', isCorrect: true }),
      createChoice({ id: 'c2', questionId: 'q1', label: 'B', sortOrder: 2 }),
    ],
  });
}

describe('session question stage', () => {
  it.each(['tutor', 'exam'] as const)(
    'names a fully answered %s session and keeps the old action empty',
    async (mode) => {
      const answered = createQuestionState(
        'q1',
        mode === 'exam'
          ? { draftSelectedChoiceId: 'c1', draftSavedAt: ANSWERED_AT }
          : {
              latestSelectedChoiceId: 'c1',
              latestIsCorrect: true,
              latestAnsweredAt: ANSWERED_AT,
            },
      );
      const session = createPracticeSession({
        mode,
        startedAt,
        questionIds: ['q1'],
        questionStates: [answered],
      });
      const { getNextQuestion } = createTestDeps({
        questions: [makeQuestion()],
        sessions: [session],
        now,
      });
      await expect(getNextQuestion.execute(input, 'stage')).resolves.toEqual({
        stage: 'all-answered',
        mode,
      });
      await expect(getNextQuestion.execute(input)).resolves.toBeNull();
      const explicit = await getNextQuestion.execute(
        {
          ...input,
          questionId: 'q1',
        },
        'stage',
      );
      expect(explicit).toMatchObject({
        stage: 'question',
        item: { questionId: 'q1', session: { mode } },
      });
      if (mode === 'exam') {
        expect(explicit).toMatchObject({
          item: {
            session: { draftSelectedChoiceId: 'c1', latestIsCorrect: null },
          },
        });
        expect(explicit).not.toHaveProperty('item.session.previousSubmission');
      } else {
        expect(explicit).toMatchObject({
          item: { session: { previousSubmission: { correctChoiceId: 'c1' } } },
        });
      }
    },
  );

  it.each(['tutor', 'exam'] as const)(
    'returns a live %s question with the same content and mode as the old action',
    async (mode) => {
      const session = createPracticeSession({
        mode,
        startedAt,
        questionIds: ['q1'],
      });
      const { getNextQuestion } = createTestDeps({
        questions: [makeQuestion()],
        sessions: [session],
        now,
      });
      const legacy = await getNextQuestion.execute(input);
      expect(legacy).toMatchObject({
        questionId: 'q1',
        session: { mode, sessionId: SESSION_ID },
      });
      const reply = await getNextQuestion.execute(input, 'stage');
      expect(reply).toEqual({ stage: 'question', item: legacy });
      expect(reply).not.toHaveProperty('item.choices.0.isCorrect');
      expect(reply).not.toHaveProperty('item.session.previousSubmission');
    },
  );

  it('keeps an unavailable item in its place without revealing content', async () => {
    const session = createPracticeSession({
      mode: 'exam',
      startedAt,
      questionIds: ['q1'],
    });
    const { getNextQuestion } = createTestDeps({
      questions: [
        createQuestion({
          id: 'q1',
          status: 'archived',
          choices: [createChoice({ id: 'c1', questionId: 'q1' })],
        }),
      ],
      sessions: [session],
      now,
    });
    const legacy = await getNextQuestion.execute(input);
    expect(legacy).toMatchObject({
      unavailable: true,
      session: { index: 0, mode: 'exam' },
    });
    const reply = await getNextQuestion.execute(input, 'stage');
    expect(reply).toEqual({ stage: 'question', item: legacy });
    expect(reply).not.toHaveProperty('item.stemMd');
    expect(reply).not.toHaveProperty('item.choices');
  });

  it('grades an expired exam exactly once and reports it over on a targeted read', async () => {
    const session = createPracticeSession({
      mode: 'exam',
      startedAt,
      questionIds: ['q1'],
    });
    const calls: Array<{ sessionId: string; userId: string }> = [];
    const { getNextQuestion } = createTestDeps({
      sessions: [session],
      now: expired,
      expiredExamFinalizer: {
        execute: async (input) => {
          calls.push(input);
        },
      },
    });
    const reply = await getNextQuestion.execute(
      {
        ...input,
        questionId: 'q1',
      },
      'stage',
    );
    expect(calls).toEqual([input]);
    expect(reply).toEqual({ stage: 'over', mode: 'exam' });
  });

  it.each(['tutor', 'exam'] as const)(
    'reports a previously ended %s session without changing the old refusal',
    async (mode) => {
      const session = createPracticeSession({
        mode,
        startedAt,
        questionIds: ['q1'],
        endedAt: ANSWERED_AT,
      });
      const { getNextQuestion } = createTestDeps({ sessions: [session], now });
      await expect(getNextQuestion.execute(input)).rejects.toMatchObject({
        code: 'CONFLICT',
        details: { reason: PracticeSessionConflictReasons.AlreadyEnded },
      });
      await expect(getNextQuestion.execute(input, 'stage')).resolves.toEqual({
        stage: 'over',
        mode,
      });
    },
  );

  it('recognizes only a confirmed finish when another tab races expiry', async () => {
    const session = createPracticeSession({
      mode: 'exam',
      startedAt,
      questionIds: ['q1'],
    });
    const finalizerFailure = (error: unknown) =>
      createTestDeps({
        sessions: [session],
        now: expired,
        expiredExamFinalizer: {
          execute: async () => {
            throw error;
          },
        },
      }).getNextQuestion;
    for (const error of [
      new ApplicationError('CONFLICT', 'Practice session already ended'),
      practiceSessionStateChangedConcurrentlyError(),
      new Error('lost response'),
    ]) {
      await expect(
        finalizerFailure(error).execute(input, 'stage'),
      ).rejects.toBe(error);
    }
    const ended = practiceSessionAlreadyEndedError();
    await expect(finalizerFailure(ended).execute(input)).rejects.toBe(ended);
    await expect(
      finalizerFailure(ended).execute(input, 'stage'),
    ).resolves.toEqual({ stage: 'over', mode: 'exam' });
  });
});
