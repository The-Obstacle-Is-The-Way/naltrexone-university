'use client';

import { useCallback, useRef, useState } from 'react';
import {
  type ExamResultsSubstage,
  resolvePostExamReviewCurrentQuestionId,
  usePracticeSessionExamResultsContinuity,
} from '@/app/(app)/app/practice/[sessionId]/hooks/use-practice-session-exam-results-continuity';
import { usePracticeSessionNavigator } from '@/app/(app)/app/practice/[sessionId]/hooks/use-practice-session-navigator';
import { usePracticeSessionReviewStageState } from '@/app/(app)/app/practice/[sessionId]/hooks/use-practice-session-review-stage-state';
import { usePracticeSessionSummaryReview } from '@/app/(app)/app/practice/[sessionId]/hooks/use-practice-session-summary-review';
import {
  type EndSessionInput,
  endSession,
  type ForThisVisit,
  forEveryVisit,
} from '@/app/(app)/app/practice/[sessionId]/practice-session-page-logic';
import type { LoadState } from '@/app/(app)/app/practice/practice-page-logic';
import type {
  ExamDraftAnswer,
  ExamDraftSaveResult,
} from '@/app/(app)/app/practice/shared/question-flow-actions';
import { getThrownErrorMessage } from '@/app/(app)/app/shared/error-message-helpers';
import type { ShownAnswer } from '@/app/(app)/app/shared/shown-answer';
import { reportClientError } from '@/lib/report-client-error';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import type {
  EndPracticeSessionOutput,
  FinalizeExamAnswersOutput,
  GetCompletedSessionQuestionsWithFeedbackOutput,
  GetPracticeSessionReviewOutput,
  GetPracticeSessionSummaryOutput,
} from '@/src/adapters/controllers/practice-controller';
import type { NextQuestion } from '@/src/application/use-cases/get-next-question';

type SessionIdInput = { sessionId: string };
type EndPracticeSessionActionInput = SessionIdInput & {
  idempotencyKey?: string;
};
type FinalizeExamAnswersActionInput = SessionIdInput & {
  idempotencyKey?: string;
  finalDraftAnswer?: ExamDraftAnswer;
  onlyIfExpired?: boolean;
};

export type { ExamResultsSubstage };
export { resolvePostExamReviewCurrentQuestionId };

export type UsePracticeSessionReviewStageInput = {
  sessionId: string;
  isMounted: () => boolean;
  canUpdateExam?: () => boolean;
  onExamEnded?: () => void;
  onResultsUnavailable?: () => void;
  isExamExpiring?: (() => boolean) | undefined;
  sessionInfo: NextQuestion['session'];
  questionId: string | null;
  submitResult: ShownAnswer | null;
  sessionMode: 'tutor' | 'exam' | null;
  setSessionMode: (mode: 'tutor' | 'exam' | null) => void;
  setLoadState: (state: LoadState) => void;
  forThisVisit?: ForThisVisit;
  onNavigatorLoaded?: (list: GetPracticeSessionReviewOutput) => void;
  resetQuestionState: () => void;
  onReviewEnded: (canCommit: () => boolean) => void;
  loadSpecificQuestion: (questionId: string) => void;
  saveCurrentExamDraft: () => Promise<ExamDraftSaveResult>;
  endPracticeSessionFn: (
    input: EndPracticeSessionActionInput,
  ) => Promise<ActionResult<EndPracticeSessionOutput>>;
  finalizeExamAnswersFn: (
    input: FinalizeExamAnswersActionInput,
  ) => Promise<ActionResult<FinalizeExamAnswersOutput>>;
  getPracticeSessionReviewFn: (
    input: SessionIdInput,
  ) => Promise<ActionResult<GetPracticeSessionReviewOutput>>;
  getCompletedSessionQuestionsWithFeedbackFn: (
    input: SessionIdInput,
  ) => Promise<ActionResult<GetCompletedSessionQuestionsWithFeedbackOutput>>;
  getPracticeSessionSummaryFn: (
    input: SessionIdInput,
  ) => Promise<ActionResult<GetPracticeSessionSummaryOutput>>;
};

export function usePracticeSessionReviewStage(
  input: UsePracticeSessionReviewStageInput,
) {
  const { forThisVisit = forEveryVisit } = input;
  const [summary, setSummaryState] = useState<EndPracticeSessionOutput | null>(
    null,
  );
  const [navigatorReloadCount, setNavigatorReloadCount] = useState(0);
  const endSessionIdempotencyKeyRef = useRef(crypto.randomUUID());
  const finalizeExamIdempotencyKeyRef = useRef(crypto.randomUUID());
  const examResults = usePracticeSessionExamResultsContinuity({
    summary,
    setSummaryState,
    isMounted: input.isMounted,
    sessionId: input.sessionId,
    getCompletedSessionQuestionsWithFeedbackFn:
      input.getCompletedSessionQuestionsWithFeedbackFn,
  });
  const endTutorSession = useCallback(
    () =>
      endSession({
        sessionId: input.sessionId,
        endSessionIdempotencyKey: endSessionIdempotencyKeyRef.current,
        finalizeSessionFn: input.endPracticeSessionFn,
        onResultsUnavailable:
          input.onResultsUnavailable &&
          forThisVisit(input.onResultsUnavailable),
        getPracticeSessionSummaryFn: input.getPracticeSessionSummaryFn,
        setLoadState: forThisVisit(input.setLoadState),
        setSummary: examResults.setSummary,
        resetQuestionState: input.resetQuestionState,
        rotateIdempotencyKey: () => {
          endSessionIdempotencyKeyRef.current = crypto.randomUUID();
        },
        isMounted: input.isMounted,
      }),
    [
      examResults.setSummary,
      input.endPracticeSessionFn,
      forThisVisit,
      input.onResultsUnavailable,
      input.getPracticeSessionSummaryFn,
      input.isMounted,
      input.resetQuestionState,
      input.sessionId,
      input.setLoadState,
    ],
  );
  const pendingSubmission = useRef<{
    sessionId: string;
    result: Promise<boolean>;
  } | null>(null);
  const finalizeExamSession = useCallback(
    (
      finalDraftAnswer?: ExamDraftAnswer,
      options?: Partial<
        Pick<
          EndSessionInput,
          | 'canShowResults'
          | 'finalizeSessionFn'
          | 'onlyIfExpired'
          | 'setLoadState'
          | 'setSummary'
        >
      >,
    ) => {
      // Zero can arrive during confirmed submission after a failed review
      // read. Let the timer retry only if that same session's request fails.
      const pending = pendingSubmission.current;
      if (pending?.sessionId === input.sessionId) return pending.result;
      const setLoadState = options?.setLoadState ?? input.setLoadState;
      const result = endSession({
        sessionId: input.sessionId,
        endSessionIdempotencyKey: finalizeExamIdempotencyKeyRef.current,
        ...(finalDraftAnswer ? { finalDraftAnswer } : {}),
        onExamEnded: input.onExamEnded,
        finalizeSessionFn: input.finalizeExamAnswersFn,
        getPracticeSessionSummaryFn: input.getPracticeSessionSummaryFn,
        setSummary: examResults.setSummary,
        resetQuestionState: input.resetQuestionState,
        rotateIdempotencyKey: () => {
          finalizeExamIdempotencyKeyRef.current = crypto.randomUUID();
        },
        isMounted: input.canUpdateExam ?? input.isMounted,
        ...options,
        setLoadState: forThisVisit(setLoadState),
      }).finally(() => {
        if (pendingSubmission.current?.result === result)
          pendingSubmission.current = null;
      });
      pendingSubmission.current = { sessionId: input.sessionId, result };
      return result;
    },
    [
      examResults.setSummary,
      input.canUpdateExam,
      forThisVisit,
      input.onExamEnded,
      input.finalizeExamAnswersFn,
      input.getPracticeSessionSummaryFn,
      input.isMounted,
      input.resetQuestionState,
      input.sessionId,
      input.setLoadState,
    ],
  );
  const finalizeSession = useCallback(
    () =>
      input.sessionMode === 'exam' ? finalizeExamSession() : endTutorSession(),
    [endTutorSession, finalizeExamSession, input.sessionMode],
  );
  const reviewStage = usePracticeSessionReviewStageState({
    isExamExpiring: input.isExamExpiring,
    sessionId: input.sessionId,
    isMounted: input.isMounted,
    sessionMode: input.sessionMode,
    setSessionMode: input.setSessionMode,
    resetQuestionState: input.resetQuestionState,
    loadSpecificQuestion: input.loadSpecificQuestion,
    finalizeSession,
    onReviewEnded: input.onReviewEnded,
    getPracticeSessionReviewFn: input.getPracticeSessionReviewFn,
  });
  const onRetryNavigator = useCallback(() => {
    setNavigatorReloadCount((prev) => prev + 1);
  }, []);
  const { summaryReview, summaryReviewLoadState } =
    usePracticeSessionSummaryReview({
      summary,
      sessionId: input.sessionId,
      isMounted: input.isMounted,
      getPracticeSessionReviewFn: input.getPracticeSessionReviewFn,
    });
  const { navigator, navigatorLoadState } = usePracticeSessionNavigator({
    summary,
    isInReviewStage: reviewStage.isInReviewStage,
    sessionInfo: input.sessionInfo,
    sessionId: input.sessionId,
    questionId: input.questionId,
    submitResult: input.submitResult,
    navigatorReloadCount,
    onLoaded: input.onNavigatorLoaded,
    onReviewEnded: input.onReviewEnded,
    getPracticeSessionReviewFn: input.getPracticeSessionReviewFn,
    isMounted: input.isMounted,
  });
  const onEndSession = useCallback(() => {
    void (async () => {
      try {
        if (input.sessionMode === 'exam') {
          const saveResult = await input.saveCurrentExamDraft();
          if (!saveResult.ok) return;
        }
      } catch (error) {
        if (!input.isMounted()) return;
        reportClientError(error, {
          component: 'UsePracticeSessionReviewStage',
          action: 'saveCurrentExamDraftBeforeReview',
        });
        input.setLoadState({
          status: 'error',
          message: getThrownErrorMessage(error),
        });
        return;
      }
      reviewStage.onEndSession();
    })();
  }, [
    input.isMounted,
    input.saveCurrentExamDraft,
    input.sessionMode,
    input.setLoadState,
    reviewStage.onEndSession,
  ]);
  const onFinalizeReview = useCallback(async (): Promise<boolean> => {
    if (input.sessionMode !== 'exam') {
      return reviewStage.onFinalizeReview();
    }
    // Keep errors on the review screen. Only switch to the results after a
    // successful submission or recovery of a previously completed exam.
    let finalizedSummary: EndPracticeSessionOutput | null = null;
    await finalizeExamSession(undefined, {
      setLoadState: reviewStage.setReviewLoadState,
      setSummary: (nextSummary) => {
        finalizedSummary = nextSummary;
      },
    });
    if (!input.isMounted()) return false;
    if (!finalizedSummary) return false;
    reviewStage.resetReview();
    await examResults.enterPostExamReview(finalizedSummary);
    return true;
  }, [
    examResults.enterPostExamReview,
    finalizeExamSession,
    input.isMounted,
    input.sessionMode,
    reviewStage,
  ]);
  const isSubmitting = useCallback(
    () => pendingSubmission.current?.sessionId === input.sessionId,
    [input.sessionId],
  );
  // A question reopened instead may offer no way back to the review, and a
  // submission still running reports its outcome to this screen.
  const isReviewUnavailable =
    input.sessionMode === 'exam' &&
    reviewStage.reviewLoadState.status === 'error';
  const keepReview = useCallback((): boolean => {
    if (isSubmitting()) return true;
    if (!reviewStage.isInReviewStage && !isReviewUnavailable) return false;
    reviewStage.suspendReview();
    return true;
  }, [
    isReviewUnavailable,
    isSubmitting,
    reviewStage.isInReviewStage,
    reviewStage.suspendReview,
  ]);
  const resumeReview = useCallback(() => {
    if (!isSubmitting()) reviewStage.onRetryReview();
  }, [isSubmitting, reviewStage.onRetryReview]);

  return {
    summary,
    setSummary: examResults.setSummary,
    postExamSummary: examResults.postExamSummary,
    examResultsSubstage: examResults.examResultsSubstage,
    postExamReview: examResults.postExamReview,
    postExamReviewLoadState: examResults.postExamReviewLoadState,
    postExamReviewCurrentQuestionId:
      examResults.postExamReviewCurrentQuestionId,
    summaryReview,
    summaryReviewLoadState,
    review: reviewStage.review,
    setReview: reviewStage.setReview,
    resetReview: reviewStage.resetReview,
    keepReview,
    resumeReview,
    enterReview: reviewStage.enterReview,
    setReviewLoadState: reviewStage.setReviewLoadState,
    reviewLoadState: reviewStage.reviewLoadState,
    navigator,
    navigatorLoadState,
    isInReviewStage: reviewStage.isInReviewStage,
    isReviewQuestionActive: reviewStage.isReviewQuestionActive,
    finalizeExamSession,
    onEndSession,
    onRetryReview: reviewStage.onRetryReview,
    onRetryNavigator,
    onOpenReviewQuestion: reviewStage.onOpenReviewQuestion,
    onNavigatePostExamReviewQuestion:
      examResults.onNavigatePostExamReviewQuestion,
    onReenterPostExamReview: examResults.onReenterPostExamReview,
    onRetryPostExamReview: examResults.onRetryPostExamReview,
    onViewSummary: examResults.onViewSummary,
    onFinalizeReview,
  };
}
