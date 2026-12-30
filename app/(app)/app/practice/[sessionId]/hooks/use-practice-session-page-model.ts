import { createElement, useCallback, useEffect, useMemo, useRef } from 'react';
import type { PracticeSessionPageViewProps } from '@/app/(app)/app/practice/[sessionId]/components/practice-session-page-view';
import { useExamTimer } from '@/app/(app)/app/practice/[sessionId]/hooks/use-exam-timer';
import { usePracticeSessionMarkForReview } from '@/app/(app)/app/practice/[sessionId]/hooks/use-practice-session-mark-for-review';
import { usePracticeSessionQuestionFlow } from '@/app/(app)/app/practice/[sessionId]/hooks/use-practice-session-question-flow';
import { usePracticeSessionReviewStage } from '@/app/(app)/app/practice/[sessionId]/hooks/use-practice-session-review-stage';
import { ExamTimer } from '@/app/(app)/app/practice/components/exam-timer';
import {
  fireAndForget,
  logUnhandledAsyncError,
} from '@/app/(app)/app/practice/fire-and-forget';
import { usePracticeQuestionBookmarks } from '@/app/(app)/app/practice/hooks/use-practice-question-bookmarks';
import { usePracticeQuestionFeedback } from '@/app/(app)/app/practice/hooks/use-practice-question-feedback';
import {
  type ExamDraftAnswer,
  getActionResultPracticeSessionConflictReason,
  type SessionRecovery,
} from '@/app/(app)/app/practice/shared/question-flow-actions';
import {
  endPracticeSession,
  finalizeExamAnswers,
  getCompletedSessionQuestionsWithFeedback,
  getNextQuestion,
  getPracticeSessionReview,
  getPracticeSessionSummary,
  getPracticeSessionTiming,
  saveExamDraftAnswer,
  setPracticeSessionQuestionMark,
  submitAnswer,
} from '@/app/(app)/app/shared/client-actions';
import {
  getActionResultErrorMessage,
  getThrownErrorMessage,
} from '@/app/(app)/app/shared/error-message-helpers';
import { STANDARD_READ_TIMEOUT_MS } from '@/app/(app)/app/shared/timeout-tiers';
import { reportClientError } from '@/lib/report-client-error';
import { useIsMounted } from '@/lib/use-is-mounted';
import { withTimeout } from '@/lib/with-timeout';
import type { GetPracticeSessionSummaryOutput } from '@/src/adapters/controllers/practice-controller';

const BOOTSTRAP_SUMMARY_TIMEOUT_MS = STANDARD_READ_TIMEOUT_MS;

type SummaryRecovery = {
  sessionId: string;
  promise: ReturnType<typeof getPracticeSessionSummary>;
};

type PracticeSessionPageModelOutput = Omit<
  PracticeSessionPageViewProps,
  'questionFeedback'
> & {
  questionFeedback: NonNullable<
    PracticeSessionPageViewProps['questionFeedback']
  >;
  canSubmit: boolean;
  onSubmit: () => void;
};

export function usePracticeSessionPageModel(
  sessionId: string,
): PracticeSessionPageModelOutput {
  const isPageMounted = useIsMounted();
  // A late response belongs to the session that started the request, even
  // if the same page component is now displaying a different session.
  const currentSessionIdRef = useRef(sessionId);
  currentSessionIdRef.current = sessionId;
  const isMounted = useCallback(
    () => isPageMounted() && currentSessionIdRef.current === sessionId,
    [isPageMounted, sessionId],
  );
  const bootstrapRequestIdRef = useRef(0);
  const expiryAttemptRef = useRef<{
    sessionId: string;
    deadlineAt: string | null;
    draft: ExamDraftAnswer | undefined;
    inFlight: boolean;
  } | null>(null);
  const onExamServerExpiryRef = useRef<
    ((finalDraftAnswer: ExamDraftAnswer | null) => Promise<void>) | null
  >(null);
  const recoverSessionRef = useRef<SessionRecovery | null>(null);
  const summaryRecoveryRef = useRef<SummaryRecovery | null>(null);
  const onExamServerExpiry = useCallback(
    async (finalDraftAnswer: ExamDraftAnswer | null): Promise<void> => {
      await onExamServerExpiryRef.current?.(finalDraftAnswer);
    },
    [],
  );
  const recoverSession = useCallback<SessionRecovery>(
    async (input) => {
      if (currentSessionIdRef.current !== sessionId) return true;
      return (await recoverSessionRef.current?.(input)) ?? false;
    },
    [sessionId],
  );

  useEffect(() => {
    if (summaryRecoveryRef.current?.sessionId !== sessionId) {
      summaryRecoveryRef.current = null;
    }
  }, [sessionId]);

  const questionFlow = usePracticeSessionQuestionFlow({
    sessionId,
    autoload: false,
    isMounted,
    getNextQuestionFn: getNextQuestion,
    submitAnswerFn: submitAnswer,
    saveExamDraftAnswerFn: saveExamDraftAnswer,
    onExamServerExpiry,
    recoverSession,
  });

  const onReviewEnded = useCallback(
    (canCommit: () => boolean) => {
      fireAndForget(
        recoverSession({ reason: 'review-ended', canCommit }),
        logUnhandledAsyncError,
      );
    },
    [recoverSession],
  );

  const reviewStage = usePracticeSessionReviewStage({
    onReviewEnded,
    sessionId,
    isMounted,
    sessionInfo: questionFlow.sessionInfo,
    questionId: questionFlow.question?.questionId ?? null,
    submitResult: questionFlow.submitResult,
    sessionMode: questionFlow.sessionMode,
    setSessionMode: questionFlow.setSessionMode,
    setLoadState: questionFlow.setLoadState,
    resetQuestionState: questionFlow.resetQuestionState,
    loadSpecificQuestion: questionFlow.onNavigateQuestion,
    endPracticeSessionFn: endPracticeSession,
    finalizeExamAnswersFn: finalizeExamAnswers,
    getPracticeSessionReviewFn: getPracticeSessionReview,
    getCompletedSessionQuestionsWithFeedbackFn:
      getCompletedSessionQuestionsWithFeedback,
    getPracticeSessionSummaryFn: getPracticeSessionSummary,
    saveCurrentExamDraft: questionFlow.saveCurrentExamDraft,
    getCurrentExamDraft: questionFlow.getCurrentExamDraft,
  });

  const handleExamServerExpiry = useCallback(
    async (finalDraftAnswer: ExamDraftAnswer | null): Promise<void> => {
      if (reviewStage.summary || reviewStage.postExamSummary) return;
      await reviewStage.finalizeExamSession(finalDraftAnswer ?? undefined);
    },
    [
      reviewStage.finalizeExamSession,
      reviewStage.postExamSummary,
      reviewStage.summary,
    ],
  );

  useEffect(() => {
    onExamServerExpiryRef.current = handleExamServerExpiry;
    return () => {
      if (onExamServerExpiryRef.current === handleExamServerExpiry) {
        onExamServerExpiryRef.current = null;
      }
    };
  }, [handleExamServerExpiry]);

  const currentPostExamBookmarkQuestion = useMemo(() => {
    const currentRow =
      reviewStage.postExamReview?.rows.find(
        (row) => row.questionId === reviewStage.postExamReviewCurrentQuestionId,
      ) ??
      reviewStage.postExamReview?.rows[0] ??
      null;

    if (!currentRow?.isAvailable) return null;
    return { questionId: currentRow.questionId };
  }, [reviewStage.postExamReview, reviewStage.postExamReviewCurrentQuestionId]);
  const currentPostExamFeedbackQuestion = useMemo(() => {
    const currentRow =
      reviewStage.postExamReview?.rows.find(
        (row) => row.questionId === reviewStage.postExamReviewCurrentQuestionId,
      ) ??
      reviewStage.postExamReview?.rows[0] ??
      null;

    if (!currentRow?.isAvailable) return null;
    return {
      questionId: currentRow.questionId,
      attemptId: null,
      practiceSessionId: sessionId,
    };
  }, [
    reviewStage.postExamReview,
    reviewStage.postExamReviewCurrentQuestionId,
    sessionId,
  ]);
  const activeQuestionFeedbackQuestion = useMemo(() => {
    if (questionFlow.sessionMode === 'exam') return null;
    if (!questionFlow.question) return null;
    if (
      questionFlow.submitResult === null ||
      typeof questionFlow.submitResult.isCorrect !== 'boolean'
    ) {
      return null;
    }

    return {
      questionId: questionFlow.question.questionId,
      attemptId: questionFlow.submitResult.attemptId,
      practiceSessionId: sessionId,
    };
  }, [
    questionFlow.question,
    questionFlow.sessionMode,
    questionFlow.submitResult,
    sessionId,
  ]);

  const bookmarks = usePracticeQuestionBookmarks({
    question: currentPostExamBookmarkQuestion ?? questionFlow.question,
    isMounted,
  });
  const currentFeedbackQuestion =
    currentPostExamFeedbackQuestion ?? activeQuestionFeedbackQuestion;
  const questionFeedback = usePracticeQuestionFeedback({
    question: currentFeedbackQuestion,
    isReviewMode: currentFeedbackQuestion !== null,
    isMounted,
  });

  const deadlineAt = questionFlow.sessionInfo?.deadlineAt ?? null;
  const finalizeExpiredExam = useCallback(async (): Promise<boolean> => {
    // Capture once at zero. A retry must not change the choice or include
    // the wait for a failed submission in the time spent on the question.
    let attempt = expiryAttemptRef.current;
    if (attempt?.sessionId !== sessionId || attempt.deadlineAt !== deadlineAt) {
      attempt = {
        sessionId,
        deadlineAt,
        draft: questionFlow.getCurrentExamDraft() ?? undefined,
        inFlight: false,
      };
      expiryAttemptRef.current = attempt;
    }
    if (attempt.inFlight) return true;
    attempt.inFlight = true;
    try {
      // BUG-254, BUG-347: send the draft directly within the grace window.
      const finalized = await reviewStage.finalizeExamSession(attempt.draft, {
        onlyIfExpired: true,
      });
      if (!finalized) attempt.inFlight = false;
      return finalized;
    } catch (error) {
      attempt.inFlight = false;
      if (isMounted()) {
        reportClientError(error, {
          component: 'UsePracticeSessionPageModel',
          action: 'finalizeExpiredExam',
        });
        questionFlow.setLoadState({
          status: 'error',
          message: 'Could not submit your exam. Retrying automatically.',
        });
      }
      return false;
    }
  }, [
    deadlineAt,
    isMounted,
    questionFlow.getCurrentExamDraft,
    questionFlow.setLoadState,
    reviewStage.finalizeExamSession,
    sessionId,
  ]);

  const isTimerActive =
    questionFlow.sessionMode === 'exam' &&
    typeof questionFlow.sessionInfo?.deadlineAt === 'string' &&
    !reviewStage.summary &&
    !reviewStage.review &&
    !reviewStage.postExamSummary &&
    !reviewStage.postExamReview;
  const readExamTiming = useCallback(async () => {
    const result = await withTimeout(
      getPracticeSessionTiming({ sessionId }),
      STANDARD_READ_TIMEOUT_MS,
    );
    if (!result.ok) return null;
    const attempt = expiryAttemptRef.current;
    // React can batch zero and the corrected countdown into one render.
    // Release the captured draft on the server sample itself.
    if (
      attempt?.sessionId === sessionId &&
      result.data.deadlineAt === attempt.deadlineAt &&
      (result.data.remainingMs ?? 0) > 0
    ) {
      expiryAttemptRef.current = null;
    }
    return result.data;
  }, [sessionId]);
  const timerState = useExamTimer({
    deadlineAt,
    remainingMs: questionFlow.sessionInfo?.remainingMs ?? null,
    readTiming: readExamTiming,
    isExamActive: isTimerActive,
    onExpire: finalizeExpiredExam,
  });
  const examTimer = timerState
    ? createElement(ExamTimer, {
        remainingSeconds: timerState.remainingSeconds,
        isExpired: timerState.isExpired,
        milestoneAnnouncement: timerState.milestoneAnnouncement,
      })
    : undefined;

  const applyBootstrapSummary = useCallback(
    (summary: GetPracticeSessionSummaryOutput) => {
      reviewStage.setSummary(summary);
      questionFlow.setSessionMode(summary.mode);
      questionFlow.resetQuestionState();
      questionFlow.setLoadState({ status: 'ready' });
    },
    [
      questionFlow.resetQuestionState,
      questionFlow.setLoadState,
      questionFlow.setSessionMode,
      reviewStage.setSummary,
    ],
  );

  const showReadError = useCallback(
    (message: string) => {
      questionFlow.resetQuestionState();
      questionFlow.setLoadState({ status: 'error', message });
    },
    [questionFlow.resetQuestionState, questionFlow.setLoadState],
  );

  const readRecoverySummary = useCallback(() => {
    const current = summaryRecoveryRef.current;
    if (current?.sessionId === sessionId) return current.promise;
    const promise = withTimeout(
      getPracticeSessionSummary({ sessionId }),
      BOOTSTRAP_SUMMARY_TIMEOUT_MS,
    ).finally(() => {
      if (summaryRecoveryRef.current?.promise === promise) {
        summaryRecoveryRef.current = null;
      }
    });
    summaryRecoveryRef.current = { sessionId, promise };
    return promise;
  }, [sessionId]);

  const recoverSessionView = useCallback<SessionRecovery>(
    async ({ reason, canCommit }) => {
      if (reviewStage.summary || reviewStage.postExamSummary) return true;
      if (reason === 'empty' && questionFlow.sessionMode === 'tutor')
        return false;

      const requestId = bootstrapRequestIdRef.current;
      const stillCurrent = () =>
        bootstrapRequestIdRef.current === requestId &&
        isMounted() &&
        canCommit();

      // Keep the original conflict for a tutor or a session of unknown mode.
      // A completed review or a known ended exam can only retry results.
      const keepConflict =
        reason === 'ended' && questionFlow.sessionMode !== 'exam';
      if (reason !== 'empty' && !keepConflict) {
        questionFlow.resetQuestionState();
        questionFlow.setSessionMode(null);
        questionFlow.setLoadState({ status: 'loading' });
      }

      try {
        const result = await readRecoverySummary();
        if (!stillCurrent()) return true;
        if (result.ok) {
          applyBootstrapSummary(result.data);
          return true;
        }
        if (keepConflict) return false;

        // Only the summary API's reasonless conflict means "still active".
        // An explicit End session can finish a tutor session. Reopening one
        // must only read its mode, including after a failed read and retry.
        if (
          reason !== 'empty' ||
          result.error.code !== 'CONFLICT' ||
          result.error.details?.reason !== undefined
        ) {
          showReadError(getActionResultErrorMessage(result));
          return true;
        }
        const review = await withTimeout(
          getPracticeSessionReview({ sessionId }),
          STANDARD_READ_TIMEOUT_MS,
        );
        if (!stillCurrent()) return true;
        if (!review.ok) {
          showReadError(getActionResultErrorMessage(review));
          return true;
        }
        questionFlow.setLoadState({ status: 'ready' });
        return reviewStage.enterReview(review.data, stillCurrent);
      } catch (error) {
        if (!stillCurrent()) return true;
        reportClientError(error, {
          component: 'UsePracticeSessionPageModel',
          action: 'recoverSessionView',
        });
        if (keepConflict) return false;
        showReadError(getThrownErrorMessage(error));
        return true;
      }
    },
    [
      applyBootstrapSummary,
      isMounted,
      questionFlow.sessionMode,
      questionFlow.setLoadState,
      questionFlow.setSessionMode,
      readRecoverySummary,
      questionFlow.resetQuestionState,
      reviewStage.enterReview,
      reviewStage.postExamSummary,
      reviewStage.summary,
      sessionId,
      showReadError,
    ],
  );

  useEffect(() => {
    recoverSessionRef.current = recoverSessionView;
    return () => {
      if (recoverSessionRef.current === recoverSessionView) {
        recoverSessionRef.current = null;
      }
    };
  }, [recoverSessionView]);

  const bootstrapSessionSummary = useCallback(() => {
    const requestId = bootstrapRequestIdRef.current + 1;
    bootstrapRequestIdRef.current = requestId;
    reviewStage.setSummary(null);
    questionFlow.setLoadState({ status: 'loading' });

    void withTimeout(
      getPracticeSessionSummary({ sessionId }),
      BOOTSTRAP_SUMMARY_TIMEOUT_MS,
    )
      .then((result) => {
        if (requestId !== bootstrapRequestIdRef.current || !isMounted()) return;

        if (result.ok) {
          applyBootstrapSummary(result.data);
          return;
        }

        const practiceSessionConflictReason =
          getActionResultPracticeSessionConflictReason(result);
        const isLegacyReasonlessConflict =
          result.error.code === 'CONFLICT' &&
          result.error.details?.reason === undefined;
        if (
          practiceSessionConflictReason !== undefined ||
          isLegacyReasonlessConflict
        ) {
          questionFlow.onTryAgain();
          return;
        }

        showReadError(getActionResultErrorMessage(result));
      })
      .catch((error: unknown) => {
        if (requestId !== bootstrapRequestIdRef.current || !isMounted()) return;
        reportClientError(error, {
          component: 'UsePracticeSessionPageModel',
          action: 'bootstrapSessionSummary',
        });
        showReadError(getThrownErrorMessage(error));
      });
  }, [
    sessionId,
    isMounted,
    applyBootstrapSummary,
    questionFlow.onTryAgain,
    questionFlow.setLoadState,
    showReadError,
    reviewStage.setSummary,
  ]);

  useEffect(() => {
    bootstrapSessionSummary();
    return () => {
      bootstrapRequestIdRef.current += 1;
    };
  }, [bootstrapSessionSummary]);

  const onTryAgain = useCallback(() => {
    if (!questionFlow.question) {
      bootstrapSessionSummary();
      return;
    }

    // A failed load leaves no question on screen. An exam question that is
    // still there may hold an unsaved choice, which loading would drop.
    if (questionFlow.question.session?.mode === 'exam') {
      questionFlow.onNavigateQuestion(questionFlow.question.questionId);
      return;
    }

    questionFlow.onTryAgain();
  }, [
    bootstrapSessionSummary,
    questionFlow.onNavigateQuestion,
    questionFlow.onTryAgain,
    questionFlow.question,
  ]);
  const onSubmit = useCallback((): void => {
    fireAndForget(
      questionFlow.onSubmit({
        allowExamCommit: reviewStage.isReviewQuestionActive,
      }),
      logUnhandledAsyncError,
    );
  }, [questionFlow.onSubmit, reviewStage.isReviewQuestionActive]);

  const { isMarkingForReview, onToggleMarkForReview } =
    usePracticeSessionMarkForReview({
      question: questionFlow.question,
      sessionMode: questionFlow.sessionMode,
      sessionInfo: questionFlow.sessionInfo,
      sessionId,
      applySessionInfo: questionFlow.applySessionInfo,
      setLoadState: questionFlow.setLoadState,
      setReview: reviewStage.setReview,
      isMounted,
      setPracticeSessionQuestionMarkFn: setPracticeSessionQuestionMark,
      recoverServerExpiredExam: questionFlow.recoverServerExpiredExam,
    });

  return {
    summary: reviewStage.summary,
    postExamSummary: reviewStage.postExamSummary,
    examResultsSubstage: reviewStage.examResultsSubstage,
    postExamReview: reviewStage.postExamReview,
    postExamReviewLoadState: reviewStage.postExamReviewLoadState,
    postExamReviewCurrentQuestionId:
      reviewStage.postExamReviewCurrentQuestionId,
    summaryReview: reviewStage.summaryReview,
    summaryReviewLoadState: reviewStage.summaryReviewLoadState,
    review: reviewStage.review,
    reviewLoadState: reviewStage.reviewLoadState,
    navigator: reviewStage.navigator,
    navigatorLoadState: reviewStage.navigatorLoadState,
    examTimer,
    sessionMode: questionFlow.sessionMode,
    sessionInfo: questionFlow.sessionInfo,
    loadState: questionFlow.loadState,
    question: questionFlow.question,
    unavailableItem: questionFlow.unavailableItem,
    selectedChoiceId: questionFlow.selectedChoiceId,
    isAnswered: questionFlow.isAnswered,
    submitResult: questionFlow.submitResult,
    isPending: questionFlow.isPending || timerState?.isExpired === true,
    bookmarkStatus: bookmarks.bookmarkStatus,
    isBookmarked: bookmarks.isBookmarked,
    isMarkingForReview,
    bookmarkMessage: bookmarks.bookmarkMessage,
    bookmarkMessageVersion: bookmarks.bookmarkMessageVersion,
    questionFeedback,
    canSubmit: questionFlow.canSubmit,
    onEndSession: reviewStage.onEndSession,
    onRetryReview: reviewStage.onRetryReview,
    onRetryPostExamReview: reviewStage.onRetryPostExamReview,
    onRetryNavigator: reviewStage.onRetryNavigator,
    onTryAgain,
    onRetryBookmarks: bookmarks.onRetryBookmarks,
    onToggleBookmark: bookmarks.onToggleBookmark,
    onToggleMarkForReview,
    onSelectChoice: questionFlow.onSelectChoice,
    onSubmit,
    onNextQuestion: questionFlow.onNextQuestion,
    onNavigateQuestion: questionFlow.onNavigateQuestion,
    onOpenReviewQuestion: reviewStage.onOpenReviewQuestion,
    onNavigatePostExamReviewQuestion:
      reviewStage.onNavigatePostExamReviewQuestion,
    onReenterPostExamReview: reviewStage.onReenterPostExamReview,
    onViewSummary: reviewStage.onViewSummary,
    onFinalizeReview: reviewStage.onFinalizeReview,
  };
}
