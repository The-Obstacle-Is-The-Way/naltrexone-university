import { useCallback, useEffect, useRef } from 'react';
import {
  type LoadState,
  loadNextQuestion,
  type PracticeFilters,
  submitAnswerForQuestion,
} from '@/app/(app)/app/practice/practice-page-logic';
import { useQuestionFlowCore } from '@/app/(app)/app/practice/shared/use-question-flow-core';
import type {
  getNextQuestion,
  submitAnswer,
} from '@/app/(app)/app/shared/client-actions';
import { runReportedAsyncAction } from '@/app/(app)/app/shared/reported-async-action';
import type { ShownAnswer } from '@/app/(app)/app/shared/shown-answer';
import {
  type ChoiceSelectionOrigin,
  shouldCommitChoiceSelection,
} from '@/components/question/choice-selection';
import { reportClientError } from '@/lib/report-client-error';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import type { RequestOf } from '@/src/adapters/controllers/create-action';
import type { NextQuestion } from '@/src/application/use-cases/get-next-question';

export type UsePracticeQuestionAnswerFlowInput = {
  filters: PracticeFilters;
  isMounted: () => boolean;
  getNextQuestionFn: (
    input: RequestOf<typeof getNextQuestion>,
  ) => Promise<ActionResult<NextQuestion | null>>;
  submitAnswerFn: typeof submitAnswer;
  onQuestionAnswered?: (() => void) | undefined;
};

export type UsePracticeQuestionAnswerFlowOutput = {
  question: NextQuestion | null;
  selectedChoiceId: string | null;
  isAnswered: boolean;
  submitResult: ShownAnswer | null;
  loadState: LoadState;
  isPending: boolean;
  canSubmit: boolean;
  questionAreaRef: React.RefObject<HTMLElement | null>;
  onTryAgain: () => void;
  onSubmit: () => Promise<void>;
  onSelectChoice: (choiceId: string, origin: ChoiceSelectionOrigin) => void;
  onNextQuestion: () => void;
};

export function getFocusRecoveryTransition(input: {
  status: LoadState['status'];
  pendingFocus: boolean;
}): {
  pendingFocus: boolean;
  shouldFocus: boolean;
} {
  if (input.status === 'error') {
    return { pendingFocus: true, shouldFocus: false };
  }

  if (input.status === 'ready' && input.pendingFocus) {
    return { pendingFocus: false, shouldFocus: true };
  }

  return {
    pendingFocus: input.pendingFocus,
    shouldFocus: false,
  };
}

export function usePracticeQuestionAnswerFlow(
  input: UsePracticeQuestionAnswerFlowInput,
): UsePracticeQuestionAnswerFlowOutput {
  const {
    question,
    selectedChoiceId,
    isAnswered,
    submitResult,
    loadState,
    isPending,
    runInForeground,
    questionLoadedAt,
    submitRequestToken,
    setLoadState,
    setSelectedChoiceId,
    setSubmitResult,
    setSubmitRequestToken,
    setQuestionLoadedAt,
    setQuestion,
    createIdempotencyKey,
    createRequestSequenceId,
    isLatestRequest,
    isMounted,
    canSubmit,
    onSelectChoice: selectChoice,
  } = useQuestionFlowCore({ isMounted: input.isMounted });
  const questionAreaRef = useRef<HTMLElement | null>(null);
  const pendingFocusAfterError = useRef(false);
  const commitInFlightRef = useRef<Promise<void> | null>(null);

  const onTryAgain = useCallback(() => {
    void runInForeground(async () => {
      // The learner can be back, or choose another status, before their answer
      // is stored. Next does not hold this read back until then (BUG-417).
      if (commitInFlightRef.current) {
        setLoadState({ status: 'loading' });
        await commitInFlightRef.current;
      }
      await loadNextQuestion({
        getNextQuestionFn: input.getNextQuestionFn,
        filters: input.filters,
        nowMs: Date.now,
        setLoadState,
        setSelectedChoiceId,
        setSubmitResult,
        setSubmitRequestToken,
        setQuestionLoadedAt,
        setQuestion,
        createRequestSequenceId,
        isLatestRequest,
        isMounted,
      });
    });
  }, [
    createRequestSequenceId,
    input.filters,
    input.getNextQuestionFn,
    isLatestRequest,
    isMounted,
    setLoadState,
    setQuestion,
    setQuestionLoadedAt,
    setSelectedChoiceId,
    setSubmitRequestToken,
    setSubmitResult,
    runInForeground,
  ]);

  useEffect(onTryAgain, [onTryAgain]);

  // Focus the question area after recovering from an error.
  // Handles both direct error->ready and error->loading->ready transitions.
  useEffect(() => {
    const transition = getFocusRecoveryTransition({
      status: loadState.status,
      pendingFocus: pendingFocusAfterError.current,
    });
    pendingFocusAfterError.current = transition.pendingFocus;
    if (transition.shouldFocus) {
      questionAreaRef.current?.focus();
    }
  }, [loadState.status]);

  const commitChoice = useCallback(
    (choiceId: string | null) => {
      if (commitInFlightRef.current) return Promise.resolve();

      const commit = runInForeground(() =>
        runReportedAsyncAction({
          run: () =>
            submitAnswerForQuestion({
              question,
              selectedChoiceId: choiceId,
              questionLoadedAtMs: questionLoadedAt,
              submitRequestToken,
              createIdempotencyKey,
              setSubmitRequestToken,
              submitAnswerFn: input.submitAnswerFn,
              nowMs: Date.now,
              setLoadState,
              setSubmitResult,
              onSuccess: input.onQuestionAnswered,
              createRequestSequenceId,
              isLatestRequest,
              isMounted,
            }),
          onUnhandledError: (error) => {
            reportClientError(error, {
              component: 'UsePracticeQuestionAnswerFlow',
              action: 'submitAnswer',
            });
          },
        }),
      ).finally(() => {
        commitInFlightRef.current = null;
      });
      commitInFlightRef.current = commit;
      return commit;
    },
    [
      createRequestSequenceId,
      createIdempotencyKey,
      input.onQuestionAnswered,
      input.submitAnswerFn,
      isLatestRequest,
      isMounted,
      question,
      questionLoadedAt,
      submitRequestToken,
      setLoadState,
      setSubmitRequestToken,
      setSubmitResult,
      runInForeground,
    ],
  );

  const onSubmit = useCallback(() => {
    if (isPending || !canSubmit) return Promise.resolve();
    return commitChoice(selectedChoiceId);
  }, [canSubmit, commitChoice, isPending, selectedChoiceId]);

  const onSelectChoice = useCallback(
    (choiceId: string, origin: ChoiceSelectionOrigin) => {
      if (isPending || commitInFlightRef.current) return;

      const changed = selectChoice(choiceId);
      if (!changed) return;
      if (!shouldCommitChoiceSelection(origin)) return;

      void commitChoice(choiceId);
    },
    [commitChoice, isPending, selectChoice],
  );

  return {
    question,
    selectedChoiceId,
    isAnswered,
    submitResult,
    loadState,
    isPending,
    canSubmit,
    questionAreaRef,
    onTryAgain,
    onSubmit,
    onSelectChoice,
    onNextQuestion: onTryAgain,
  };
}
