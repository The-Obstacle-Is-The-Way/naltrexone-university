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
import {
  isPracticeSessionNotFound,
  useSessionRequests,
} from '@/app/(app)/app/practice/[sessionId]/hooks/use-session-requests';
import type { ForThisVisit } from '@/app/(app)/app/practice/[sessionId]/practice-session-page-logic';
import { ExamTimer } from '@/app/(app)/app/practice/components/exam-timer';
import {
  fireAndForget,
  logUnhandledAsyncError,
} from '@/app/(app)/app/practice/fire-and-forget';
import { usePracticeQuestionBookmarks } from '@/app/(app)/app/practice/hooks/use-practice-question-bookmarks';
import { usePracticeQuestionFeedback } from '@/app/(app)/app/practice/hooks/use-practice-question-feedback';
import type {
  ExamDraftAnswer,
  SessionRecovery,
} from '@/app/(app)/app/practice/shared/question-flow-actions';
import {
  getActionResultErrorMessage,
  getThrownErrorMessage,
} from '@/app/(app)/app/shared/error-message-helpers';
import { STANDARD_READ_TIMEOUT_MS } from '@/app/(app)/app/shared/timeout-tiers';
import { reportClientError } from '@/lib/report-client-error';
import { useIsMounted } from '@/lib/use-is-mounted';
import { withTimeout } from '@/lib/with-timeout';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import type {
  GetPracticeSessionReviewOutput,
  GetPracticeSessionSummaryOutput,
} from '@/src/adapters/controllers/practice-controller';

type SummaryRecovery = {
  sessionId: string;
  promise: Promise<ActionResult<GetPracticeSessionSummaryOutput>>;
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
  // Leaving and reopening the same session also invalidates its old reads.
  const sessionGenerationRef = useRef(0);
  // Next keeps a page that the learner leaves, so a request can outlast the
  // visit that sent it. What it reports then is about a screen that is gone.
  const endedVisitsRef = useRef(0);
  const forThisVisit = useCallback<ForThisVisit>((show) => {
    const endedVisits = endedVisitsRef.current;
    return (state) => {
      if (endedVisitsRef.current === endedVisits) show(state);
    };
  }, []);
  const expiryAttemptRef = useRef<{
    sessionId: string;
    deadlineAt: string | null;
    draft: ExamDraftAnswer | undefined;
  } | null>(null);
  // A response from before zero cannot reopen editing or submit again.
  // Confirmed completion also takes precedence over a pending submission.
  const completedSessionId = useRef<string | null>(null);
  // The session whose results have arrived. React shows them a moment later,
  // and the first ones stay.
  const resultsSessionId = useRef<string | null>(null);
  const canUpdateExam = useCallback(
    () => isMounted() && completedSessionId.current !== sessionId,
    [isMounted, sessionId],
  );
  // BUG-405: the learner no longer has this session, most likely because they
  // abandoned the exam in another tab. Nothing on the page can help then, and
  // the timer would submit the exam every few seconds until the tab closes.
  const [goneSessionId, setGoneSessionId] = useState<string | null>(null);
  const isSessionGone = goneSessionId === sessionId;
  const onSessionGone = useCallback(() => {
    // `isMounted` is also false once the page has moved to another session.
    if (!isMounted()) return;
    completedSessionId.current = sessionId;
    setGoneSessionId(sessionId);
  }, [isMounted, sessionId]);
  const requests = useSessionRequests(onSessionGone);
  const isExamExpiring = useCallback(
    () =>
      expiryAttemptRef.current?.sessionId === sessionId ||
      completedSessionId.current === sessionId,
    [sessionId],
  );
  const [serverExpiry, setServerExpiry] = useState<{
    sessionId: string;
    draft: ExamDraftAnswer | null;
  } | null>(null);
  const cutoff = serverExpiry?.sessionId === sessionId ? serverExpiry : null;
  // What the page still holds for a learner who left and may return.
  const keptRef = useRef<'question' | 'review' | null>(null);
  const recoverSessionRef = useRef<SessionRecovery | null>(null);
  const summaryRecoveryRef = useRef<SummaryRecovery | null>(null);
  const onExamServerExpiry = useCallback(
    async (draft: ExamDraftAnswer | null): Promise<void> => {
      // The server can reach zero first. Run the same timer submission and
      // retry path regardless of which response reported expiry first.
      if (isMounted() && !isExamExpiring())
        setServerExpiry({ sessionId, draft });
    },
    [isMounted, isExamExpiring, sessionId],
  );
  const recoverSession = useCallback<SessionRecovery>(
    async (input) => {
      if (currentSessionIdRef.current !== sessionId) return true;
      return (await recoverSessionRef.current?.(input)) ?? false;
    },
    [sessionId],
  );

  const onExamEnded = useCallback(() => {
    if (!canUpdateExam()) return;
    fireAndForget(
      recoverSession({ reason: 'ended', canCommit: isMounted }),
      logUnhandledAsyncError,
    );
  }, [canUpdateExam, isMounted, recoverSession]);

  const questionFlow = usePracticeSessionQuestionFlow({
    sessionId,
    autoload: false,
    isMounted,
    isExamExpiring,
    getSessionQuestionFn: requests.getSessionQuestion,
    submitAnswerFn: requests.submitAnswer,
    saveExamDraftAnswerFn: requests.saveExamDraftAnswer,
    onExamEnded,
    onExamServerExpiry,
    recoverSession,
    forThisVisit,
  });

  const lockCompletedSession = useCallback(() => {
    completedSessionId.current = sessionId;
    questionFlow.resetQuestionState();
    questionFlow.setSessionMode(null);
  }, [sessionId, questionFlow.resetQuestionState, questionFlow.setSessionMode]);

  const showReadError = useCallback(
    (message: string) => {
      questionFlow.resetQuestionState();
      questionFlow.setLoadState({ status: 'error', message });
    },
    [questionFlow.resetQuestionState, questionFlow.setLoadState],
  );

  const onReviewEnded = useCallback(
    (canCommit: () => boolean) => {
      fireAndForget(
        recoverSession({ reason: 'review-ended', canCommit }),
        logUnhandledAsyncError,
      );
    },
    [recoverSession],
  );

  // The list and the question both hold the question's mark. The list is newer:
  // the reply to a mark can be lost, or come after the learner has left.
  const takeMarkFromList = useCallback(
    (list: GetPracticeSessionReviewOutput) => {
      questionFlow.applySessionInfo((info) => {
        const row = list.rows.find(({ order }) => order - 1 === info?.index);
        return info && row && row.markedForReview !== info.isMarkedForReview
          ? { ...info, isMarkedForReview: row.markedForReview }
          : info;
      });
    },
    [questionFlow.applySessionInfo],
  );

  const reviewStage = usePracticeSessionReviewStage({
    onReviewEnded,
    onResultsUnavailable: lockCompletedSession,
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
    endPracticeSessionFn: requests.endPracticeSession,
    finalizeExamAnswersFn: requests.finalizeExamAnswers,
    getPracticeSessionReviewFn: requests.getPracticeSessionReview,
    getCompletedSessionQuestionsWithFeedbackFn:
      requests.getCompletedSessionQuestionsWithFeedback,
    getPracticeSessionSummaryFn: requests.getPracticeSessionSummary,
    saveCurrentExamDraft: questionFlow.saveCurrentExamDraft,
    forThisVisit,
    onNavigatorLoaded: takeMarkFromList,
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

  // The results can come from the submission or from a read of their own, if
  // another reply said first that the exam had ended (BUG-412).
  const showSummary = useCallback(
    (summary: GetPracticeSessionSummaryOutput) => {
      if (resultsSessionId.current === sessionId) return;
      resultsSessionId.current = sessionId;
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
      sessionId,
    ],
  );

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
        finalizeSessionFn: requests.submitExpiredExam,
        canShowResults: isMounted,
        setSummary: showSummary,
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
    isMounted,
    questionFlow.getCurrentExamDraft,
    questionFlow.setLoadState,
    requests.submitExpiredExam,
    reviewStage.finalizeExamSession,
    sessionId,
    showSummary,
  ]);

  const isTimerActive =
    !isSessionGone &&
    questionFlow.sessionMode === 'exam' &&
    questionFlow.sessionInfo?.sessionId === sessionId &&
    typeof questionFlow.sessionInfo.deadlineAt === 'string' &&
    !reviewStage.summary &&
    !reviewStage.review &&
    !reviewStage.postExamSummary &&
    !reviewStage.postExamReview;
  const readExamTiming = useCallback(async () => {
    const result = await requests.getPracticeSessionTiming({ sessionId });
    if (result.ok) return result.data;
    if (isPracticeSessionNotFound(result)) return null;
    throw new Error(getActionResultErrorMessage(result));
  }, [requests.getPracticeSessionTiming, sessionId]);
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

  const readRecoverySummary = useCallback(() => {
    const current = summaryRecoveryRef.current;
    if (current?.sessionId === sessionId) return current.promise;
    const promise = withTimeout(
      requests.getPracticeSessionSummary({ sessionId }),
      STANDARD_READ_TIMEOUT_MS,
    ).finally(() => {
      if (summaryRecoveryRef.current?.promise === promise) {
        summaryRecoveryRef.current = null;
      }
    });
    summaryRecoveryRef.current = { sessionId, promise };
    return promise;
  }, [requests.getPracticeSessionSummary, sessionId]);

  const recoverSessionView = useCallback<SessionRecovery>(
    async (destination) => {
      if (
        resultsSessionId.current === sessionId ||
        reviewStage.summary ||
        reviewStage.postExamSummary
      )
        return true;
      const { reason, canCommit } = destination;
      if (reason === 'all-answered' && destination.mode === 'tutor') {
        questionFlow.setSessionMode(destination.mode);
        return false;
      }

      const generation = sessionGenerationRef.current;
      const stillCurrent = () =>
        sessionGenerationRef.current === generation &&
        isMounted() &&
        canCommit();

      // Expiry can overtake the review read. Only confirmed completion
      // may interrupt the timer's retry at that point.
      const canApply = (ended: boolean) =>
        stillCurrent() &&
        (ended || reason !== 'all-answered' || !isExamExpiring());

      // Preserve the original AlreadyEnded message on a failed tutor read.
      // Wait for that read to finish before locking out newer navigation.
      const keepConflict =
        reason === 'ended' && questionFlow.sessionMode !== 'exam';
      const readFailed = (message: string) => {
        if (keepConflict) {
          lockCompletedSession();
          return false;
        }
        if (reason === 'all-answered') {
          // The learner can still submit an exam whose review fails to load.
          questionFlow.setSessionMode('exam');
          questionFlow.resetQuestionState();
          questionFlow.setLoadState({ status: 'ready' });
          reviewStage.setReviewLoadState({ status: 'error', message });
          return true;
        }
        showReadError(message);
        return true;
      };
      if (reason !== 'all-answered' && !keepConflict) {
        lockCompletedSession();
        reviewStage.resetReview();
        questionFlow.setLoadState({ status: 'loading' });
      }

      try {
        if (reason !== 'all-answered') {
          const result = await readRecoverySummary();
          if (!stillCurrent()) return true;
          if (result.ok) {
            showSummary(result.data);
            return true;
          }
          return readFailed(getActionResultErrorMessage(result));
        }

        const review = await withTimeout(
          requests.getPracticeSessionReview({ sessionId }),
          STANDARD_READ_TIMEOUT_MS,
        );
        if (!canApply(review.ok && Boolean(review.data.endedAt))) return true;
        if (!review.ok) return readFailed(getActionResultErrorMessage(review));
        questionFlow.setLoadState({ status: 'ready' });
        return reviewStage.enterReview(review.data, stillCurrent);
      } catch (error) {
        if (!canApply(false)) return true;
        reportClientError(error, {
          component: 'UsePracticeSessionPageModel',
          action: 'recoverSessionView',
        });
        return readFailed(getThrownErrorMessage(error));
      }
    },
    [
      showSummary,
      isExamExpiring,
      isMounted,
      questionFlow.sessionMode,
      questionFlow.resetQuestionState,
      questionFlow.setLoadState,
      questionFlow.setSessionMode,
      readRecoverySummary,
      requests.getPracticeSessionReview,
      lockCompletedSession,
      reviewStage.enterReview,
      reviewStage.resetReview,
      reviewStage.setReviewLoadState,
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

  function startVisit() {
    const kept = keptRef.current;
    keptRef.current = null;
    // A kept question goes on as it was. At zero the timer has already sent
    // its choice, and a question read would grade the exam without it.
    if (kept === 'review') reviewStage.resumeReview();
    else if (kept === null) questionFlow.onTryAgain();
  }

  // Next keeps hidden routes mounted. Clear this visit on departure so its
  // timer, navigator and breakdown wait for a fresh stage. Keep only what a
  // fresh stage cannot bring back.
  function endVisit(leftSessionId: string) {
    sessionGenerationRef.current += 1;
    summaryRecoveryRef.current = null;
    const wasClosed = completedSessionId.current === leftSessionId;
    completedSessionId.current = null;
    resultsSessionId.current = null;
    setGoneSessionId(null);
    // The page can also be moving on to another session.
    const canReturn = currentSessionIdRef.current === leftSessionId;
    const unsavedChoiceId =
      questionFlow.getCurrentExamDraft()?.selectedChoiceId ?? null;
    if (
      canReturn &&
      !wasClosed &&
      (unsavedChoiceId !== null || (isTimerActive && isExamExpiring()))
    ) {
      keptRef.current = 'question';
      reviewStage.resetReview();
      return;
    }
    expiryAttemptRef.current = null;
    setServerExpiry(null);
    reviewStage.setSummary(null);
    questionFlow.resetQuestionState();
    // Without a question, ready would read as "No more questions found."
    questionFlow.setLoadState({ status: 'loading' });
    // A closed page has no review to return to, even while a submission it
    // sent is unanswered (BUG-405).
    if (canReturn && !wasClosed && reviewStage.keepReview()) {
      keptRef.current = 'review';
      return;
    }
    endedVisitsRef.current += 1;
    reviewStage.resetReview();
    questionFlow.setSessionMode(null);
  }

  // A visit starts and ends with what is on the page at that moment, but only
  // a new session or a return starts another one.
  const visitRef = useRef({ start: startVisit, end: endVisit });
  useEffect(() => {
    visitRef.current = { start: startVisit, end: endVisit };
  });
  useEffect(() => {
    visitRef.current.start();
    return () => visitRef.current.end(sessionId);
  }, [sessionId]);

  const onTryAgain = useCallback(() => {
    if (completedSessionId.current === sessionId) {
      onReviewEnded(isMounted);
      return;
    }

    // An exam question still on screen after a failed load may hold an
    // unsaved choice, which loading would drop.
    if (questionFlow.question?.session?.mode === 'exam') {
      questionFlow.onNavigateQuestion(questionFlow.question.questionId);
      return;
    }

    questionFlow.onTryAgain();
  }, [
    sessionId,
    onReviewEnded,
    isMounted,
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
      isMounted: canUpdateExam,
      setPracticeSessionQuestionMarkFn: requests.setPracticeSessionQuestionMark,
      onExamEnded,
      recoverServerExpiredExam: questionFlow.recoverServerExpiredExam,
    });

  return {
    isSessionGone,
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
