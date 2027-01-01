'use client';

import type { Dispatch, SetStateAction } from 'react';
import { useCallback, useRef, useState } from 'react';
import type { LoadState } from '@/app/(app)/app/practice/practice-page-logic';
import {
  getActionResultErrorMessage,
  getThrownErrorMessage,
} from '@/app/(app)/app/shared/error-message-helpers';
import { STANDARD_READ_TIMEOUT_MS } from '@/app/(app)/app/shared/timeout-tiers';
import {
  reportClientError,
  shouldReportClientError,
} from '@/lib/report-client-error';
import { withTimeout } from '@/lib/with-timeout';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import type { GetPracticeSessionReviewOutput } from '@/src/adapters/controllers/practice-controller';
import type { GetPracticeSessionReviewInput as GetPracticeSessionReviewUseCaseInput } from '@/src/application/use-cases';

const SESSION_REVIEW_TIMEOUT_MS = STANDARD_READ_TIMEOUT_MS;

export type UsePracticeSessionReviewStageStateInput = {
  sessionId: string;
  isMounted: () => boolean;
  isExamExpiring?: (() => boolean) | undefined;
  sessionMode: 'tutor' | 'exam' | null;
  setSessionMode: (mode: 'tutor' | 'exam' | null) => void;
  resetQuestionState: () => void;
  loadSpecificQuestion: (questionId: string) => void;
  finalizeSession: () => Promise<boolean>;
  onReviewEnded: (canCommit: () => boolean) => void;
  getPracticeSessionReviewFn: (
    input: Pick<GetPracticeSessionReviewUseCaseInput, 'sessionId'>,
  ) => Promise<ActionResult<GetPracticeSessionReviewOutput>>;
};

export type UsePracticeSessionReviewStageStateOutput = {
  review: GetPracticeSessionReviewOutput | null;
  resetReview: () => void;
  suspendReview: () => void;
  enterReview: (
    data: GetPracticeSessionReviewOutput,
    canCommit: () => boolean,
  ) => boolean;
  setReview: Dispatch<SetStateAction<GetPracticeSessionReviewOutput | null>>;
  reviewLoadState: LoadState;
  setReviewLoadState: (state: LoadState) => void;
  isInReviewStage: boolean;
  isReviewQuestionActive: boolean;
  onEndSession: () => void;
  onRetryReview: () => void;
  onOpenReviewQuestion: (questionId: string) => void;
  onFinalizeReview: () => Promise<boolean>;
};

export function usePracticeSessionReviewStageState(
  input: UsePracticeSessionReviewStageStateInput,
): UsePracticeSessionReviewStageStateOutput {
  const [review, setReview] = useState<GetPracticeSessionReviewOutput | null>(
    null,
  );
  const [reviewLoadState, setReviewLoadState] = useState<LoadState>({
    status: 'idle',
  });
  const [isInReviewStage, setIsInReviewStage] = useState(false);
  const [isReviewQuestionActive, setIsReviewQuestionActive] = useState(false);
  const pendingReview = useRef<symbol | null>(null);
  const finalizeSessionSafely = useCallback((): void => {
    void input.finalizeSession().catch((error) => {
      if (!input.isMounted()) return;
      reportClientError(error, {
        component: 'UsePracticeSessionReviewStageState',
        action: 'finalizeSession',
      });
      setReviewLoadState({
        status: 'error',
        message: getThrownErrorMessage(error),
      });
    });
  }, [input.finalizeSession, input.isMounted]);

  // Reopening a session and explicitly asking to end one can share this
  // transition. Only the explicit action may finish an active tutor session.
  const enterReview = useCallback(
    (data: GetPracticeSessionReviewOutput, canCommit: () => boolean) => {
      const activeExam = data.mode === 'exam' && !data.endedAt;
      setIsReviewQuestionActive(false);
      setIsInReviewStage(activeExam);
      setReviewLoadState({ status: activeExam ? 'ready' : 'idle' });
      setReview(activeExam ? data : null);
      // Another tab may have submitted since the preceding read or save.
      if (data.endedAt) {
        input.onReviewEnded(canCommit);
        return true;
      }
      input.setSessionMode(data.mode);
      if (activeExam) input.resetQuestionState();
      return activeExam;
    },
    [input.onReviewEnded, input.resetQuestionState, input.setSessionMode],
  );

  const loadReview = useCallback(async (): Promise<void> => {
    if (pendingReview.current) return;
    const request = Symbol();
    pendingReview.current = request;
    function canApplyReview(ended = false) {
      if (!input.isMounted() || pendingReview.current !== request) return false;
      // A completed review proves another submission won. Even at zero the
      // only remaining action is to read results.
      if (ended || !input.isExamExpiring?.()) return true;
      setReviewLoadState({ status: 'idle' });
      return false;
    }
    setReviewLoadState({ status: 'loading' });

    try {
      let res: Awaited<ReturnType<typeof input.getPracticeSessionReviewFn>>;
      try {
        res = await withTimeout(
          input.getPracticeSessionReviewFn({ sessionId: input.sessionId }),
          SESSION_REVIEW_TIMEOUT_MS,
        );
      } catch (error) {
        if (!canApplyReview()) return;
        reportClientError(error, {
          component: 'UsePracticeSessionReviewStageState',
          action: 'loadReview',
        });
        setReviewLoadState({
          status: 'error',
          message: getThrownErrorMessage(error),
        });
        return;
      }
      if (!canApplyReview(res.ok && Boolean(res.data.endedAt))) return;

      if (!res.ok) {
        if (shouldReportClientError(res.error)) {
          reportClientError(res.error, {
            component: 'UsePracticeSessionReviewStageState',
            action: 'loadReview',
          });
        }
        setReviewLoadState({
          status: 'error',
          message: getActionResultErrorMessage(res),
        });
        return;
      }

      if (!enterReview(res.data, input.isMounted)) finalizeSessionSafely();
    } finally {
      if (pendingReview.current === request) pendingReview.current = null;
    }
  }, [
    input.getPracticeSessionReviewFn,
    input.isMounted,
    input.isExamExpiring,
    enterReview,
    input.sessionId,
    finalizeSessionSafely,
  ]);

  const onOpenReviewQuestion = useCallback(
    (questionId: string): void => {
      setReview(null);
      setReviewLoadState({ status: 'idle' });
      setIsInReviewStage(false);
      setIsReviewQuestionActive(true);
      input.loadSpecificQuestion(questionId);
    },
    [input.loadSpecificQuestion],
  );

  // Returning to a cached route starts a new visit to the same session. A
  // review the learner left shows as loading until that visit reads it again.
  const suspendReview = useCallback(() => {
    pendingReview.current = null;
    setReview(null);
    setReviewLoadState({ status: 'loading' });
    setIsInReviewStage(true);
  }, []);

  const resetReview = useCallback(() => {
    pendingReview.current = null;
    setReview(null);
    setReviewLoadState({ status: 'idle' });
    setIsInReviewStage(false);
    setIsReviewQuestionActive(false);
  }, []);

  const onFinalizeReview = useCallback((): Promise<boolean> => {
    resetReview();
    return input.finalizeSession();
  }, [input.finalizeSession, resetReview]);

  const onEndSession = useCallback(() => {
    if (
      input.sessionMode === 'exam' ||
      isInReviewStage ||
      input.sessionMode === null
    ) {
      void loadReview();
      return;
    }
    finalizeSessionSafely();
  }, [input.sessionMode, isInReviewStage, loadReview, finalizeSessionSafely]);

  const onRetryReview = useCallback(() => {
    void loadReview();
  }, [loadReview]);

  return {
    review,
    resetReview,
    suspendReview,
    enterReview,
    setReview,
    reviewLoadState,
    setReviewLoadState,
    isInReviewStage,
    isReviewQuestionActive,
    onEndSession,
    onRetryReview,
    onOpenReviewQuestion,
    onFinalizeReview,
  };
}
