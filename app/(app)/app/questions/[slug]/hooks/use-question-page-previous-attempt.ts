import { useEffect, useMemo, useRef, useState } from 'react';
import {
  type LoadState,
  loadPreviousAttempt,
  type ReviewHydrationState,
  type SessionUnansweredReveal,
} from '@/app/(app)/app/questions/[slug]/question-page-logic';
import { getPreviousAttempt } from '@/app/(app)/app/shared/client-actions';
import type { GetQuestionBySlugOutput } from '@/src/adapters/controllers/question-view-controller';
import type { SubmitAnswerOutput } from '@/src/application/use-cases/submit-answer';

export type UseQuestionPagePreviousAttemptInput = {
  mode?: 'review' | null | undefined;
  attemptId?: string | undefined;
  sessionId?: string | undefined;
  loadState: LoadState;
  question: GetQuestionBySlugOutput | null;
  setSelectedChoiceId: (choiceId: string | null) => void;
  setSubmitResult: (result: SubmitAnswerOutput | null) => void;
  setSessionUnansweredReveal: (reveal: SessionUnansweredReveal | null) => void;
  isMounted: () => boolean;
  startTransition: (fn: () => void) => void;
};

export type UseQuestionPagePreviousAttemptOutput = {
  isLoadingPreviousAttempt: boolean;
  reviewHydrationState: ReviewHydrationState | null;
  reviewSessionMode: 'tutor' | 'exam' | null;
  resetReviewHydrationState: () => void;
};

export function useQuestionPagePreviousAttempt(
  input: UseQuestionPagePreviousAttemptInput,
): UseQuestionPagePreviousAttemptOutput {
  const [isLoadingPreviousAttempt, setIsLoadingPreviousAttempt] = useState(
    input.mode === 'review',
  );
  const [reviewHydrationState, setReviewHydrationState] =
    useState<ReviewHydrationState | null>(
      input.mode === 'review' ? 'no_prior_attempt' : null,
    );
  const [reviewSessionMode, setReviewSessionMode] = useState<
    'tutor' | 'exam' | null
  >(null);
  const latestPreviousAttemptRequestId = useRef(0);
  const activePreviousAttemptRequestId = useRef<number | null>(null);
  const latestQuestionIdRef = useRef(input.question?.questionId ?? null);
  latestQuestionIdRef.current = input.question?.questionId ?? null;
  const isMountedRef = useRef(input.isMounted);
  isMountedRef.current = input.isMounted;
  const startTransitionRef = useRef(input.startTransition);
  startTransitionRef.current = input.startTransition;

  useEffect(() => {
    const isMounted = () => isMountedRef.current();
    const question = input.question;

    latestPreviousAttemptRequestId.current += 1;
    const requestId = latestPreviousAttemptRequestId.current;
    const requestQuestionId = latestQuestionIdRef.current;
    const clearPreviousAttemptLoadingIfActive = () => {
      if (activePreviousAttemptRequestId.current === null) return;
      activePreviousAttemptRequestId.current = null;
      if (isMounted()) {
        setIsLoadingPreviousAttempt(false);
      }
    };

    if (input.mode !== 'review') return;
    if (input.loadState.status !== 'ready') {
      clearPreviousAttemptLoadingIfActive();
      return;
    }
    // When the address names no session or attempt, the question's own read
    // chose the attempt, so name that one. The latest may be newer by now,
    // given in another tab on another revision (BUG-401). Null means the
    // learner has none. A server rolled back to an older release says nothing,
    // so ask it for the latest.
    const attemptId = input.attemptId ?? question?.review?.attemptId;
    if (!question || (attemptId === null && !input.sessionId)) {
      clearPreviousAttemptLoadingIfActive();
      if (isMounted()) {
        setIsLoadingPreviousAttempt(false);
        setReviewHydrationState('no_prior_attempt');
      }
      return;
    }

    activePreviousAttemptRequestId.current = requestId;
    setIsLoadingPreviousAttempt(true);
    setReviewHydrationState('no_prior_attempt');

    startTransitionRef.current(() => {
      void loadPreviousAttempt({
        questionId: question.questionId,
        attemptId: attemptId ?? undefined,
        sessionId: input.sessionId,
        getPreviousAttemptFn: getPreviousAttempt,
        setSelectedChoiceId: input.setSelectedChoiceId,
        setSubmitResult: input.setSubmitResult,
        setReviewSessionMode,
        setSessionUnansweredReveal: input.setSessionUnansweredReveal,
        setReviewHydrationState,
        isMounted,
        isStale: () =>
          latestPreviousAttemptRequestId.current !== requestId ||
          latestQuestionIdRef.current !== requestQuestionId,
      }).finally(() => {
        if (!isMounted()) return;
        if (latestPreviousAttemptRequestId.current !== requestId) return;
        if (latestQuestionIdRef.current !== requestQuestionId) return;
        if (activePreviousAttemptRequestId.current !== requestId) return;
        activePreviousAttemptRequestId.current = null;
        setIsLoadingPreviousAttempt(false);
      });
    });
  }, [
    input.mode,
    input.attemptId,
    input.sessionId,
    input.loadState.status,
    input.question,
    input.setSelectedChoiceId,
    input.setSubmitResult,
    input.setSessionUnansweredReveal,
  ]);

  const resetReviewHydrationState = useMemo(() => {
    return () => {
      latestPreviousAttemptRequestId.current += 1;
      activePreviousAttemptRequestId.current = null;
      setIsLoadingPreviousAttempt(false);
      setReviewHydrationState('no_prior_attempt');
      setReviewSessionMode(null);
    };
  }, []);

  const isReview = input.mode === 'review';
  return {
    isLoadingPreviousAttempt: isReview && isLoadingPreviousAttempt,
    reviewHydrationState: isReview ? reviewHydrationState : null,
    reviewSessionMode: isReview ? reviewSessionMode : null,
    resetReviewHydrationState,
  };
}
