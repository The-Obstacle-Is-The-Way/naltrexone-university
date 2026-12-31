import { describe, expect, it, vi } from 'vitest';
import { renderHook } from 'vitest-browser-react';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import type { GetPracticeSessionReviewOutput } from '@/src/adapters/controllers/practice-controller';
import type { NextQuestion } from '@/src/application/use-cases/get-next-question';
import type { SubmitAnswerOutput } from '@/src/application/use-cases/submit-answer';
import { ok } from '@/tests/test-helpers/ok';
import {
  BROWSER_CHOICE_1_ID,
  BROWSER_QUESTION_1_ID,
  BROWSER_QUESTION_2_ID,
  BROWSER_SESSION_ID,
  createReviewResponse,
} from './practice-session-page-model.browser.fixtures';
import { usePracticeSessionNavigator } from './use-practice-session-navigator';

type HookProps = {
  sessionInfo: NextQuestion['session'];
  questionId: string;
  submitResult: SubmitAnswerOutput | null;
};

function sessionInfoAt(index: number): NextQuestion['session'] {
  return {
    sessionId: BROWSER_SESSION_ID,
    mode: 'tutor',
    deadlineAt: null,
    remainingMs: null,
    index,
    total: 2,
    isMarkedForReview: false,
  };
}

function gradedAnswer(): SubmitAnswerOutput {
  return {
    attemptId: crypto.randomUUID(),
    isCorrect: true,
    correctChoiceId: BROWSER_CHOICE_1_ID,
    explanationMd: null,
    referenceMd: null,
    choiceExplanations: [],
  };
}

describe('usePracticeSessionNavigator (browser)', () => {
  // BUG-398: "Next" clears the last answer's result before the next question
  // loads. Nothing the buttons show has changed then, and a browser sends
  // server actions one at a time, so a read for it delays the learner's next.
  it('reads the buttons after each answer and after the next question loads, not when Next clears the result', async () => {
    const getPracticeSessionReviewFn = vi.fn<
      () => Promise<ActionResult<GetPracticeSessionReviewOutput>>
    >(async () =>
      ok(
        createReviewResponse({
          mode: 'tutor',
          totalCount: 2,
          answeredCount: 0,
          markedCount: 0,
        }),
      ),
    );
    const isMounted = () => true;
    const onReviewEnded = vi.fn();
    const firstQuestion = {
      sessionInfo: sessionInfoAt(0),
      questionId: BROWSER_QUESTION_1_ID,
    };
    const hook = await renderHook(
      (props: HookProps = { ...firstQuestion, submitResult: null }) =>
        usePracticeSessionNavigator({
          ...props,
          summary: null,
          isInReviewStage: false,
          sessionId: BROWSER_SESSION_ID,
          navigatorReloadCount: 0,
          onReviewEnded,
          getPracticeSessionReviewFn,
          isMounted,
        }),
    );
    const readsAfter = async (props: HookProps) => {
      await hook.rerender(props);
      await expect
        .poll(() => hook.result.current.navigatorLoadState.status)
        .toBe('ready');
      return getPracticeSessionReviewFn.mock.calls.length;
    };
    await expect
      .poll(() => hook.result.current.navigatorLoadState.status)
      .toBe('ready');
    expect(getPracticeSessionReviewFn).toHaveBeenCalledTimes(1);

    const answered = { ...firstQuestion, submitResult: gradedAnswer() };
    expect(await readsAfter(answered)).toBe(2);
    expect(await readsAfter({ ...firstQuestion, submitResult: null })).toBe(2);
    const secondQuestion = {
      sessionInfo: sessionInfoAt(1),
      questionId: BROWSER_QUESTION_2_ID,
    };
    expect(await readsAfter({ ...secondQuestion, submitResult: null })).toBe(3);
    expect(
      await readsAfter({ ...secondQuestion, submitResult: gradedAnswer() }),
    ).toBe(4);
  });
});
