import {
  createElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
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
  type EndedSessionConflictRecovery,
  type ExamDraftAnswer,
  getActionResultPracticeSessionConflictReason,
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

type EndedSessionSummaryRecovery = {
  sessionId: string;
  promise: Promise<Awaited<
    ReturnType<typeof getPracticeSessionSummary>
  > | null>;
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
  } | null>(null);
  // A response from before zero cannot reopen editing or submit again.
  // Confirmed completion also takes precedence over a pending submission.
  const completedExamId = useRef<string | null>(null);
  const canUpdateExam = useCallback(
    () => isMounted() && completedExamId.current !== sessionId,
    [isMounted, sessionId],
  );
  const isExamExpiring = useCallback(
    () =>
      expiryAttemptRef.current?.sessionId === sessionId ||
      completedExamId.current === sessionId,
    [sessionId],
  );
  const [serverExpiry, setServerExpiry] = useState<{
    sessionId: string;
    draft: ExamDraftAnswer | null;
  } | null>(null);
  const cutoff = serverExpiry?.sessionId === sessionId ? serverExpiry : null;
  const recoverEndedSessionConflictRef =
    useRef<EndedSessionConflictRecovery | null>(null);
  const recoverEndedSessionSummaryPromiseRef =
    useRef<EndedSessionSummaryRecovery | null>(null);
  const [shouldRetryBootstrap, setShouldRetryBootstrap] = useState(false);
  const onExamServerExpiry = useCallback(
    async (draft: ExamDraftAnswer | null): Promise<void> => {
      // The server can reach zero first. Run the same timer submission and
      // retry path regardless of which response reported expiry first.
      if (isMounted() && !isExamExpiring())
        setServerExpiry({ sessionId, draft });
    },
    [isMounted, isExamExpiring, sessionId],
  );
  const recoverEndedSessionConflict = useCallback(
    async (input: { canCommit: () => boolean }): Promise<boolean> => {
      return (await recoverEndedSessionConflictRef.current?.(input)) ?? false;
    },
    [],
  );

  const onExamEnded = useCallback(() => {
    if (!canUpdateExam()) return;
    fireAndForget(
      recoverEndedSessionConflict({ canCommit: isMounted }),
      logUnhandledAsyncError,
    );
  }, [canUpdateExam, isMounted, recoverEndedSessionConflict]);

  useEffect(() => {
    if (recoverEndedSessionSummaryPromiseRef.current?.sessionId !== sessionId) {
      recoverEndedSessionSummaryPromiseRef.current = null;
    }
  }, [sessionId]);

  const questionFlow = usePracticeSessionQuestionFlow({
    sessionId,
    autoload: false,
    isMounted,
    isExamExpiring,
    getNextQuestionFn: getNextQuestion,
    submitAnswerFn: submitAnswer,
    saveExamDraftAnswerFn: saveExamDraftAnswer,
    onExamEnded,
    onExamServerExpiry,
    recoverEndedSessionConflict,
  });

  const reviewStage = usePracticeSessionReviewStage({
    sessionId,
    canUpdateExam,
    isExamExpiring,
    onExamEnded,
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
  });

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
    if (!canUpdateExam()) return true;
    // Capture once at zero. A retry must not change the choice or include
    // the wait for a failed submission in the time spent on the question.
    let attempt = expiryAttemptRef.current;
    if (attempt?.sessionId !== sessionId || attempt.deadlineAt !== deadlineAt) {
      attempt = {
        sessionId,
        deadlineAt,
        draft:
          (cutoff ? cutoff.draft : questionFlow.getCurrentExamDraft()) ??
          undefined,
      };
      expiryAttemptRef.current = attempt;
    }
    try {
      // BUG-254, BUG-347: send the draft directly within the grace window.
      return await reviewStage.finalizeExamSession(attempt.draft, {
        onlyIfExpired: true,
      });
    } catch (error) {
      if (canUpdateExam()) {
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
    cutoff,
    deadlineAt,
    canUpdateExam,
    questionFlow.getCurrentExamDraft,
    questionFlow.setLoadState,
    reviewStage.finalizeExamSession,
    sessionId,
  ]);

  const isTimerActive =
    questionFlow.sessionMode === 'exam' &&
    questionFlow.sessionInfo?.sessionId === sessionId &&
    typeof questionFlow.sessionInfo.deadlineAt === 'string' &&
    !reviewStage.summary &&
    !reviewStage.review &&
    !reviewStage.postExamSummary &&
    !reviewStage.postExamReview;
  const readExamTiming = useCallback(async () => {
    const result = await withTimeout(
      getPracticeSessionTiming({ sessionId }),
      STANDARD_READ_TIMEOUT_MS,
    );
    return result.ok ? result.data : null;
  }, [sessionId]);
  const timerState = useExamTimer({
    deadlineAt,
    remainingMs: questionFlow.sessionInfo?.remainingMs ?? null,
    serverExpired: cutoff !== null,
    readTiming: readExamTiming,
    // React can batch zero and a corrected countdown into one render.
    // Only an accepted timing sample can release the draft frozen at zero.
    onTimeRemaining: () => {
      expiryAttemptRef.current = null;
      setServerExpiry(null);
    },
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

  const recoverBootstrapSummaryAfterNullQuestion = useCallback(
    async (requestId: number): Promise<boolean> => {
      let result: Awaited<ReturnType<typeof getPracticeSessionSummary>>;
      try {
        result = await withTimeout(
          getPracticeSessionSummary({ sessionId }),
          BOOTSTRAP_SUMMARY_TIMEOUT_MS,
        );
      } catch (error) {
        if (isMounted()) {
          reportClientError(error, {
            component: 'UsePracticeSessionPageModel',
            action: 'recoverBootstrapSummaryAfterNullQuestion',
          });
        }
        return false;
      }

      if (requestId !== bootstrapRequestIdRef.current || !isMounted()) {
        return true;
      }
      if (!result.ok) return false;

      setShouldRetryBootstrap(false);
      applyBootstrapSummary(result.data);
      return true;
    },
    [applyBootstrapSummary, isMounted, sessionId],
  );

  const recoverEndedSessionSummary = useCallback(
    (input: { canCommit: () => boolean }): Promise<boolean> => {
      if (reviewStage.summary || reviewStage.postExamSummary) {
        return Promise.resolve(true);
      }
      const endedExam = questionFlow.sessionMode === 'exam';
      if (endedExam) {
        completedExamId.current = sessionId;
        // Stop the timer and discard the stale review before reading results.
        reviewStage.setReview(null);
        reviewStage.setReviewLoadState({ status: 'idle' });
        questionFlow.resetQuestionState();
        questionFlow.setSessionMode(null);
        questionFlow.setLoadState({ status: 'loading' });
      }
      let recovery = recoverEndedSessionSummaryPromiseRef.current;
      if (recovery?.sessionId !== sessionId) {
        recovery = null;
      }
      if (!recovery) {
        const recoverySessionId = sessionId;
        const promise = (async (): Promise<Awaited<
          ReturnType<typeof getPracticeSessionSummary>
        > | null> => {
          try {
            return await withTimeout(
              getPracticeSessionSummary({ sessionId: recoverySessionId }),
              BOOTSTRAP_SUMMARY_TIMEOUT_MS,
            );
          } catch (error) {
            if (isMounted()) {
              reportClientError(error, {
                component: 'UsePracticeSessionPageModel',
                action: 'recoverEndedSessionSummary',
              });
            }
            return null;
          }
        })();
        recovery = { sessionId: recoverySessionId, promise };
        recoverEndedSessionSummaryPromiseRef.current = recovery;
        const activeRecovery = recovery;
        void promise.finally(() => {
          if (recoverEndedSessionSummaryPromiseRef.current === activeRecovery) {
            recoverEndedSessionSummaryPromiseRef.current = null;
          }
        });
      }

      const recoverySessionId = recovery.sessionId;
      return recovery.promise.then((result) => {
        if (currentSessionIdRef.current !== recoverySessionId) return false;
        if (!isMounted() || !input.canCommit()) return false;
        if (!result?.ok) {
          setShouldRetryBootstrap(true);
          if (!endedExam) return false;
          questionFlow.setLoadState({
            status: 'error',
            message: result
              ? getActionResultErrorMessage(result)
              : 'Could not load your results.',
          });
          return true;
        }

        setShouldRetryBootstrap(false);
        applyBootstrapSummary(result.data);
        return true;
      });
    },
    [
      applyBootstrapSummary,
      isMounted,
      questionFlow.resetQuestionState,
      questionFlow.sessionMode,
      questionFlow.setLoadState,
      questionFlow.setSessionMode,
      reviewStage.setReview,
      reviewStage.setReviewLoadState,
      reviewStage.postExamSummary,
      reviewStage.summary,
      sessionId,
    ],
  );

  useEffect(() => {
    recoverEndedSessionConflictRef.current = recoverEndedSessionSummary;
    return () => {
      if (
        recoverEndedSessionConflictRef.current === recoverEndedSessionSummary
      ) {
        recoverEndedSessionConflictRef.current = null;
      }
    };
  }, [recoverEndedSessionSummary]);

  const bootstrapSessionSummary = useCallback(() => {
    const requestId = bootstrapRequestIdRef.current + 1;
    bootstrapRequestIdRef.current = requestId;
    reviewStage.setSummary(null);
    setShouldRetryBootstrap(false);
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
          questionFlow.onTryAgain({
            recoverNullQuestion: () =>
              recoverBootstrapSummaryAfterNullQuestion(requestId),
          });
          return;
        }

        setShouldRetryBootstrap(true);
        questionFlow.setLoadState({
          status: 'error',
          message: getActionResultErrorMessage(result),
        });
      })
      .catch((error: unknown) => {
        if (requestId !== bootstrapRequestIdRef.current || !isMounted()) return;
        reportClientError(error, {
          component: 'UsePracticeSessionPageModel',
          action: 'bootstrapSessionSummary',
        });
        setShouldRetryBootstrap(true);
        questionFlow.setLoadState({
          status: 'error',
          message: getThrownErrorMessage(error),
        });
      });
  }, [
    sessionId,
    isMounted,
    applyBootstrapSummary,
    questionFlow.onTryAgain,
    questionFlow.setLoadState,
    recoverBootstrapSummaryAfterNullQuestion,
    reviewStage.setSummary,
  ]);

  useEffect(() => {
    bootstrapSessionSummary();
    return () => {
      bootstrapRequestIdRef.current += 1;
    };
  }, [bootstrapSessionSummary]);

  const onTryAgain = useCallback(() => {
    if (shouldRetryBootstrap) {
      bootstrapSessionSummary();
      return;
    }

    // A failed load leaves no question on screen. An exam question that is
    // still there may hold an unsaved choice, which loading would drop.
    if (questionFlow.question?.session?.mode === 'exam') {
      questionFlow.onNavigateQuestion(questionFlow.question.questionId);
      return;
    }

    questionFlow.onTryAgain();
  }, [
    bootstrapSessionSummary,
    questionFlow.onNavigateQuestion,
    questionFlow.onTryAgain,
    questionFlow.question,
    shouldRetryBootstrap,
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
      isMounted: canUpdateExam,
      setPracticeSessionQuestionMarkFn: setPracticeSessionQuestionMark,
      onExamEnded,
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
    isPending:
      questionFlow.isPending ||
      (isTimerActive && cutoff !== null) ||
      timerState?.isExpired === true,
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
