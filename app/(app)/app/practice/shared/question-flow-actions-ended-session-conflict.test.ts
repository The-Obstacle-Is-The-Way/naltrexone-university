import { describe, expect, it, vi } from 'vitest';
import {
  runLoadQuestionFlow,
  runSubmitAnswerFlow,
} from '@/app/(app)/app/practice/shared/question-flow-actions';
import { createRequestSequencing } from '@/app/(app)/app/practice/shared/request-sequencing-test-helpers';
import type { AsyncLoadStateWithIdle } from '@/app/(app)/app/shared/load-state';
import {
  PracticeSessionConflictMessages,
  PracticeSessionConflictReasons,
} from '@/src/application/errors';

const fixtureChoice1Id = crypto.randomUUID();
const fixtureQuestion1Id = crypto.randomUUID();
const fixtureQuestionOldId = crypto.randomUUID();

describe('question-flow-actions ended-session conflict recovery', () => {
  it('runs ended-session recovery instead of committing load error for structured AlreadyEnded conflicts', async () => {
    let loadState: AsyncLoadStateWithIdle = { status: 'idle' };
    let question: unknown = { questionId: fixtureQuestionOldId };
    const recoverSession = vi.fn(async () => {
      loadState = { status: 'ready' };
      return true;
    });

    await runLoadQuestionFlow({
      ...createRequestSequencing(),
      requestInput: {},
      getQuestionFn: async () => ({
        ok: false,
        error: {
          code: 'CONFLICT',
          message: PracticeSessionConflictMessages.AlreadyEnded,
          details: { reason: PracticeSessionConflictReasons.AlreadyEnded },
        },
      }),
      nowMs: () => 9999,
      setLoadState: (next) => {
        loadState = next;
      },
      setSelectedChoiceId: () => undefined,
      setSubmitResult: () => undefined,
      setSubmitRequestToken: () => undefined,
      setQuestionLoadedAt: () => undefined,
      setQuestion: (next) => {
        question = next;
      },
      recoverSession,
    });

    expect(recoverSession).toHaveBeenCalledExactlyOnceWith({
      reason: 'ended',
      canCommit: expect.any(Function),
    });
    expect(loadState).toEqual({ status: 'ready' });
    expect(question).toEqual({ questionId: fixtureQuestionOldId });
  });

  it('keeps reasonless load CONFLICT as a generic error', async () => {
    let loadState: AsyncLoadStateWithIdle = { status: 'idle' };
    const recoverSession = vi.fn(async () => true);

    await runLoadQuestionFlow({
      ...createRequestSequencing(),
      requestInput: {},
      getQuestionFn: async () => ({
        ok: false,
        error: {
          code: 'CONFLICT',
          message: PracticeSessionConflictMessages.AlreadyEnded,
        },
      }),
      nowMs: () => 9999,
      setLoadState: (next) => {
        loadState = next;
      },
      setSelectedChoiceId: () => undefined,
      setSubmitResult: () => undefined,
      setSubmitRequestToken: () => undefined,
      setQuestionLoadedAt: () => undefined,
      setQuestion: () => undefined,
      recoverSession,
    });

    expect(recoverSession).not.toHaveBeenCalled();
    expect(loadState).toEqual({
      status: 'error',
      message: PracticeSessionConflictMessages.AlreadyEnded,
    });
  });

  it('runs ended-session recovery instead of committing submit error for structured AlreadyEnded conflicts', async () => {
    let loadState: AsyncLoadStateWithIdle = { status: 'ready' };
    const recoverSession = vi.fn(async () => {
      loadState = { status: 'ready' };
      return true;
    });

    await runSubmitAnswerFlow({
      ...createRequestSequencing(),
      question: { questionId: fixtureQuestion1Id },
      selectedChoiceId: fixtureChoice1Id,
      questionLoadedAtMs: 1000,
      submitIdempotencyKey: null,
      submitAnswerFn: async () => ({
        ok: false,
        error: {
          code: 'CONFLICT',
          message: PracticeSessionConflictMessages.AlreadyEnded,
          details: { reason: PracticeSessionConflictReasons.AlreadyEnded },
        },
      }),
      buildSubmitInput: () => ({
        questionId: fixtureQuestion1Id,
        choiceId: fixtureChoice1Id,
      }),
      nowMs: () => 3500,
      setLoadState: (next) => {
        loadState = next;
      },
      setSubmitResult: () => undefined,
      recoverSession,
    });

    expect(recoverSession).toHaveBeenCalledExactlyOnceWith({
      reason: 'ended',
      canCommit: expect.any(Function),
    });
    expect(loadState).toEqual({ status: 'ready' });
  });

  it('keeps reasonless submit CONFLICT as a generic error', async () => {
    let loadState: AsyncLoadStateWithIdle = { status: 'ready' };
    const recoverSession = vi.fn(async () => true);

    await runSubmitAnswerFlow({
      ...createRequestSequencing(),
      question: { questionId: fixtureQuestion1Id },
      selectedChoiceId: fixtureChoice1Id,
      questionLoadedAtMs: 1000,
      submitIdempotencyKey: null,
      submitAnswerFn: async () => ({
        ok: false,
        error: {
          code: 'CONFLICT',
          message: PracticeSessionConflictMessages.AlreadyEnded,
        },
      }),
      buildSubmitInput: () => ({
        questionId: fixtureQuestion1Id,
        choiceId: fixtureChoice1Id,
      }),
      nowMs: () => 3500,
      setLoadState: (next) => {
        loadState = next;
      },
      setSubmitResult: () => undefined,
      recoverSession,
    });

    expect(recoverSession).not.toHaveBeenCalled();
    expect(loadState).toEqual({
      status: 'error',
      message: PracticeSessionConflictMessages.AlreadyEnded,
    });
  });
});
