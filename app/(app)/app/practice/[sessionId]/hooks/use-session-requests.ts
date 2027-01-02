import { useMemo } from 'react';
import {
  endPracticeSession,
  finalizeExamAnswers,
  getCompletedSessionQuestionsWithFeedback,
  getPracticeSessionReview,
  getPracticeSessionSummary,
  getPracticeSessionTiming,
  getSessionQuestion,
  saveExamDraftAnswer,
  setPracticeSessionQuestionMark,
  submitAnswer,
  submitExpiredExam,
} from '@/app/(app)/app/shared/client-actions';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import { ApplicationConflictReasons } from '@/src/application/errors';

/** The learner no longer has this session. A question can be missing too. */
export function isPracticeSessionNotFound(
  result: ActionResult<unknown>,
): boolean {
  return (
    !result.ok &&
    result.error.details?.reason ===
      ApplicationConflictReasons.PracticeSessionNotFound
  );
}

/**
 * The requests that this page sends about its session. Whichever of them hears
 * first that the learner no longer has it, calls `onSessionGone`.
 */
export function useSessionRequests(onSessionGone: () => void) {
  return useMemo(() => {
    function watch<TInput, TData>(
      request: (input: TInput) => Promise<ActionResult<TData>>,
    ) {
      return async (input: TInput) => {
        const result = await request(input);
        if (isPracticeSessionNotFound(result)) onSessionGone();
        return result;
      };
    }
    return {
      endPracticeSession: watch(endPracticeSession),
      finalizeExamAnswers: watch(finalizeExamAnswers),
      getCompletedSessionQuestionsWithFeedback: watch(
        getCompletedSessionQuestionsWithFeedback,
      ),
      getPracticeSessionReview: watch(getPracticeSessionReview),
      getPracticeSessionSummary: watch(getPracticeSessionSummary),
      getPracticeSessionTiming: watch(getPracticeSessionTiming),
      getSessionQuestion: watch(getSessionQuestion),
      saveExamDraftAnswer: watch(saveExamDraftAnswer),
      setPracticeSessionQuestionMark: watch(setPracticeSessionQuestionMark),
      submitAnswer: watch(submitAnswer),
      submitExpiredExam: watch(submitExpiredExam),
    };
  }, [onSessionGone]);
}
