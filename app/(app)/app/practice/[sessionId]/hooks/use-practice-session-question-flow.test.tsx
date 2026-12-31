// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@/src/application/test-helpers/render-hook';
import { usePracticeSessionQuestionFlow } from './use-practice-session-question-flow';

const { fixtureAttempt1Id, fixtureChoice1Id, fixtureSession1Id } = vi.hoisted(
  () => ({
    fixtureAttempt1Id: crypto.randomUUID(),
    fixtureChoice1Id: crypto.randomUUID(),
    fixtureSession1Id: crypto.randomUUID(),
  }),
);

describe('usePracticeSessionQuestionFlow', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns the expected initial state contract', () => {
    const output = renderHook(() =>
      usePracticeSessionQuestionFlow({
        sessionId: fixtureSession1Id,
        isMounted: () => true,
        getSessionQuestionFn: vi.fn(),
        submitAnswerFn: vi.fn(),
        saveExamDraftAnswerFn: vi.fn(),
      }),
    );

    expect(output.sessionInfo).toBeNull();
    expect(output.sessionMode).toBeNull();
    expect(output.loadState).toEqual({ status: 'idle' });
    expect(output.question).toBeNull();
    expect(output.selectedChoiceId).toBeNull();
    expect(output.isAnswered).toBe(false);
    expect(output.submitResult).toBeNull();
    expect(output.isPending).toBe(false);
    expect(output.canSubmit).toBe(false);
    expect(typeof output.applySessionInfo).toBe('function');
    expect(typeof output.onTryAgain).toBe('function');
    expect(typeof output.onNextQuestion).toBe('function');
    expect(typeof output.onSubmit).toBe('function');
    expect(typeof output.onSelectChoice).toBe('function');
    expect(typeof output.onNavigateQuestion).toBe('function');
    expect(typeof output.setSessionMode).toBe('function');
    expect(typeof output.setLoadState).toBe('function');
    expect(typeof output.resetQuestionState).toBe('function');
    expect(typeof output.saveCurrentExamDraft).toBe('function');
  });

  it('does not programmatically submit when no session choice can be submitted', async () => {
    const submitAnswerFn = vi.fn(async () => ({
      ok: true as const,
      data: {
        attemptId: fixtureAttempt1Id,
        isCorrect: false,
        correctChoiceId: fixtureChoice1Id,
        explanationMd: null,
        referenceMd: null,
        choiceExplanations: [],
      },
    }));

    const output = renderHook(() =>
      usePracticeSessionQuestionFlow({
        sessionId: fixtureSession1Id,
        autoload: false,
        isMounted: () => true,
        getSessionQuestionFn: vi.fn(),
        submitAnswerFn,
        saveExamDraftAnswerFn: vi.fn(),
      }),
    );

    const result = await output.onSubmit();

    expect(result).toBeNull();
    expect(output.canSubmit).toBe(false);
    expect(submitAnswerFn).not.toHaveBeenCalled();
  });
});
