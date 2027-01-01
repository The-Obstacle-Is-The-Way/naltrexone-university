import { useMemo } from 'react';
import {
  type PracticeQuestionFeedbackStatus,
  type UsePracticeQuestionFeedbackOutput,
  usePracticeQuestionFeedback,
} from '@/app/(app)/app/practice/hooks/use-practice-question-feedback';
import type { QuestionMode } from '@/lib/routes';
import type { GetQuestionBySlugOutput } from '@/src/adapters/controllers/question-view-controller';

export type QuestionPageFeedbackStatus = PracticeQuestionFeedbackStatus;

export type UseQuestionPageFeedbackInput = {
  mode?: QuestionMode | null | undefined;
  question: Pick<GetQuestionBySlugOutput, 'questionId'> | null;
  attemptId?: string | null | undefined;
  practiceSessionId?: string | null | undefined;
  isMounted: () => boolean;
};

export type UseQuestionPageFeedbackOutput = UsePracticeQuestionFeedbackOutput;

export function useQuestionPageFeedback(
  input: UseQuestionPageFeedbackInput,
): UseQuestionPageFeedbackOutput {
  const isReviewMode = input.mode === 'review';
  const questionId = input.question?.questionId ?? null;
  const question = useMemo(() => {
    if (!isReviewMode || !questionId) return null;

    return {
      questionId,
      attemptId: input.attemptId ?? null,
      practiceSessionId: input.practiceSessionId ?? null,
    };
  }, [isReviewMode, questionId, input.attemptId, input.practiceSessionId]);

  return usePracticeQuestionFeedback({
    question,
    isReviewMode,
    isMounted: input.isMounted,
  });
}
