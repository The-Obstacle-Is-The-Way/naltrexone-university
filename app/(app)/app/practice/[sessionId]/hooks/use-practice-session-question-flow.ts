'use client';

// WHY large-file: this hook owns the coupled practice-session question flow state machine; splitting it would scatter timing, draft, navigation, and answer-submission invariants.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type ForThisVisit,
  forEveryVisit,
  loadNextQuestion,
  submitAnswerForQuestion,
  type UnavailableSessionItem,
} from '@/app/(app)/app/practice/[sessionId]/practice-session-page-logic';
import type { LoadState } from '@/app/(app)/app/practice/practice-page-logic';
import {
  type ExamDraftAnswer,
  type ExamDraftSaveResult,
  isExamExpiryDraftSaveConflict,
  maybeSaveDraftBeforeNavigation,
  type SessionRecovery,
  STATE_CHANGED_CONCURRENTLY_NOTICE,
} from '@/app/(app)/app/practice/shared/question-flow-actions';
import { useQuestionFlowCore } from '@/app/(app)/app/practice/shared/use-question-flow-core';
import type {
  getSessionQuestion,
  saveExamDraftAnswer,
  submitAnswer,
} from '@/app/(app)/app/shared/client-actions';
import { runReportedAsyncAction } from '@/app/(app)/app/shared/reported-async-action';
import type { ShownAnswer } from '@/app/(app)/app/shared/shown-answer';
import {
  type ChoiceSelectionOrigin,
  shouldCommitChoiceSelection,
} from '@/components/question/choice-selection';
import { useNotification } from '@/components/ui/notification-provider';
import { reportClientError } from '@/lib/report-client-error';
import type { NextQuestion } from '@/src/application/use-cases/get-next-question';
import type { SubmitAnswerOutput } from '@/src/application/use-cases/submit-answer';

export type UsePracticeSessionQuestionFlowInput = {
  sessionId: string;
  autoload?: boolean;
  isMounted: () => boolean;
  getSessionQuestionFn: typeof getSessionQuestion;
  submitAnswerFn: typeof submitAnswer;
  saveExamDraftAnswerFn: typeof saveExamDraftAnswer;
  isExamExpiring?: () => boolean;
  onExamEnded?: () => void;
  onExamServerExpiry?: (
    finalDraftAnswer: ExamDraftAnswer | null,
  ) => Promise<void>;
  recoverSession?: SessionRecovery | undefined;
  forThisVisit?: ForThisVisit;
};

type SubmitOptions = {
  allowExamCommit?: boolean;
};

export type UsePracticeSessionQuestionFlowOutput = {
  sessionInfo: NextQuestion['session'];
  sessionMode: 'tutor' | 'exam' | null;
  loadState: LoadState;
  question: NextQuestion | null;
  /**
   * The current item when its question became unavailable since the session
   * began (ADR-022 Decision 5).
   */
  unavailableItem: UnavailableSessionItem | null;
  selectedChoiceId: string | null;
  isAnswered: boolean;
  submitResult: ShownAnswer | null;
  isPending: boolean;
  canSubmit: boolean;
  applySessionInfo: (
    next:
      | NextQuestion['session']
      | ((prev: NextQuestion['session']) => NextQuestion['session']),
  ) => void;
  setSessionMode: (mode: 'tutor' | 'exam' | null) => void;
  setLoadState: (state: LoadState) => void;
  resetQuestionState: () => void;
  onTryAgain: () => void;
  onNextQuestion: () => void;
  onNavigateQuestion: (questionId: string) => void;
  onSelectChoice: (choiceId: string, origin: ChoiceSelectionOrigin) => void;
  onSubmit: (options?: SubmitOptions) => Promise<SubmitAnswerOutput | null>;
  saveCurrentExamDraft: () => Promise<ExamDraftSaveResult>;
  getCurrentExamDraft: () => ExamDraftAnswer | null;
  recoverServerExpiredExam: () => Promise<void>;
};

export function usePracticeSessionQuestionFlow(
  input: UsePracticeSessionQuestionFlowInput,
): UsePracticeSessionQuestionFlowOutput {
  const {
    question,
    setQuestion,
    selectedChoiceId,
    setSelectedChoiceId,
    isAnswered,
    submitResult,
    setSubmitResult,
    loadState,
    setLoadState,
    isPending,
    runInForeground,
    questionLoadedAt,
    submitRequestToken,
    setQuestionLoadedAt,
    setSubmitRequestToken,
    createIdempotencyKey,
    createRequestSequenceId,
    isLatestRequest,
    isMounted,
    canSubmit,
    onSelectChoice: selectChoice,
  } = useQuestionFlowCore({ isMounted: input.isMounted });
  const { forThisVisit = forEveryVisit } = input;
  const { notify } = useNotification();

  const [sessionInfo, setSessionInfo] = useState<NextQuestion['session']>(null);
  const [sessionMode, setSessionMode] = useState<'tutor' | 'exam' | null>(null);
  const [unavailableItem, setUnavailableItem] =
    useState<UnavailableSessionItem | null>(null);
  const savedExamDraftMsRef = useRef<Map<string, number>>(new Map());
  // The choice the learner made here that is not saved yet. A choice restored
  // from the server never counts: sending that one again could undo a newer
  // choice from another tab or device.
  const unsavedChoiceIdRef = useRef<string | null>(null);
  const currentExamDraftEnteredAtRef = useRef<number | null>(null);
  const leftAtRef = useRef<number | null>(null);
  const commitInFlightRef = useRef<Promise<void> | null>(null);

  const applySessionInfo = useCallback<
    UsePracticeSessionQuestionFlowOutput['applySessionInfo']
  >((next) => {
    setSessionInfo((prev) => {
      // applySessionInfo supports updater functions; call setSessionMode inside the setSessionInfo updater
      // to sync sessionMode with the resolved sessionInfo value.
      const resolved = typeof next === 'function' ? next(prev) : next;
      if (resolved?.mode) {
        setSessionMode(resolved.mode);
      }
      return resolved;
    });
  }, []);

  const loadQuestionConfig = useMemo(
    () => ({
      sessionId: input.sessionId,
      isExamExpiring: input.isExamExpiring,
      getSessionQuestionFn: input.getSessionQuestionFn,
      nowMs: Date.now,
      setLoadState,
      setSelectedChoiceId: (choiceId: string | null) => {
        unsavedChoiceIdRef.current = null;
        setSelectedChoiceId(choiceId);
      },
      setSubmitResult,
      setSubmitRequestToken,
      setQuestionLoadedAt,
      setQuestion,
      setSessionInfo: applySessionInfo,
      setUnavailableItem,
      recoverSession: input.recoverSession,
      createRequestSequenceId,
      isLatestRequest,
      isMounted,
    }),
    [
      input.sessionId,
      input.isExamExpiring,
      input.getSessionQuestionFn,
      input.recoverSession,
      applySessionInfo,
      createRequestSequenceId,
      isLatestRequest,
      isMounted,
      setLoadState,
      setQuestion,
      setQuestionLoadedAt,
      setSelectedChoiceId,
      setSubmitRequestToken,
      setSubmitResult,
    ],
  );

  const onTryAgain = useCallback(() => {
    void runInForeground(async () => {
      // The learner can be back before their answer is stored. Next does not
      // hold this read back until then (BUG-417).
      if (commitInFlightRef.current) await commitInFlightRef.current;
      await loadNextQuestion(loadQuestionConfig);
    });
  }, [loadQuestionConfig, runInForeground]);

  // Load the first question on mount and whenever the sessionId changes.
  useEffect(() => {
    if (input.autoload === false) return;
    onTryAgain();
  }, [input.autoload, onTryAgain]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: sessionId changes must clear session-scoped draft refs.
  useEffect(() => {
    savedExamDraftMsRef.current.clear();
    // Invalidate this session's outstanding reads on departure.
    return () => {
      createRequestSequenceId();
      leftAtRef.current = Date.now();
    };
  }, [input.sessionId, createRequestSequenceId]);

  // A new session can still be loading while the previous question is in state.
  const examQuestion =
    question?.session?.mode === 'exam' &&
    question.session.sessionId === input.sessionId
      ? question
      : null;

  useEffect(() => {
    if (!examQuestion?.session?.sessionId) {
      currentExamDraftEnteredAtRef.current = null;
      return;
    }

    const serverDraftSelectedChoiceId =
      examQuestion.session.draftSelectedChoiceId ?? null;
    const serverDraftCumulativeMs = examQuestion.session.draftCumulativeMs ?? 0;
    const draftCumulativeMs =
      serverDraftSelectedChoiceId !== null || serverDraftCumulativeMs > 0
        ? serverDraftCumulativeMs
        : (savedExamDraftMsRef.current.get(examQuestion.questionId) ?? 0);

    savedExamDraftMsRef.current.set(examQuestion.questionId, draftCumulativeMs);
    // Next keeps a page the learner leaves. A question still on it goes on
    // timing on return, without the time away.
    const nowMs = Date.now();
    const enteredAtMs = currentExamDraftEnteredAtRef.current;
    const leftAtMs = leftAtRef.current;
    leftAtRef.current = null;
    currentExamDraftEnteredAtRef.current =
      enteredAtMs !== null && leftAtMs !== null
        ? enteredAtMs + (nowMs - leftAtMs)
        : nowMs;
  }, [
    examQuestion?.questionId,
    examQuestion?.session?.sessionId,
    examQuestion?.session?.draftSelectedChoiceId,
    examQuestion?.session?.draftCumulativeMs,
  ]);

  const resetQuestionState = useCallback(() => {
    setSessionInfo(null);
    setQuestion(null);
    setUnavailableItem(null);
    setSubmitResult(null);
    setSelectedChoiceId(null);
    savedExamDraftMsRef.current.clear();
    currentExamDraftEnteredAtRef.current = null;
  }, [setQuestion, setSelectedChoiceId, setSubmitResult]);

  // Navigation and expiry must agree on the choice and time (BUG-254).
  // The server can grade a local choice even if a save missed the deadline.
  const readExamDraft = useCallback(() => {
    if (!examQuestion) return null;
    const nowMs = Date.now();
    const enteredAtMs = currentExamDraftEnteredAtRef.current;
    const elapsedMs =
      enteredAtMs === null ? 0 : Math.max(0, nowMs - enteredAtMs);
    const savedMs =
      savedExamDraftMsRef.current.get(examQuestion.questionId) ?? 0;
    return {
      nowMs,
      savedMs,
      draft: {
        questionId: examQuestion.questionId,
        selectedChoiceId: unsavedChoiceIdRef.current,
        cumulativeMs: savedMs + elapsedMs,
      },
    };
  }, [examQuestion]);

  const getCurrentExamDraft = useCallback(
    () => readExamDraft()?.draft ?? null,
    [readExamDraft],
  );

  const saveCurrentExamDraft =
    useCallback(async (): Promise<ExamDraftSaveResult> => {
      const snapshot = readExamDraft();
      if (!snapshot || !examQuestion?.session) return { ok: true };

      const { nowMs, savedMs, draft } = snapshot;
      const currentSession = examQuestion.session;
      const unsavedChoiceId = draft.selectedChoiceId;
      const saveResult = await maybeSaveDraftBeforeNavigation({
        sessionId: input.sessionId,
        question: examQuestion,
        unsavedChoiceId,
        currentCumulativeMs: draft.cumulativeMs,
        lastSavedDraftCumulativeMs: savedMs,
        saveExamDraftAnswerFn: input.saveExamDraftAnswerFn,
        isMounted: input.isMounted,
        setLoadState: forThisVisit(setLoadState),
        isExamExpiring: input.isExamExpiring,
        onExamEnded: input.onExamEnded,
        onSaved: (saved) => {
          savedExamDraftMsRef.current.set(saved.questionId, saved.cumulativeMs);
          if (saved.questionId === examQuestion.questionId) {
            setQuestion({
              ...examQuestion,
              session: {
                ...currentSession,
                draftSelectedChoiceId: saved.selectedChoiceId,
                draftCumulativeMs: saved.cumulativeMs,
              },
            });
            currentExamDraftEnteredAtRef.current = nowMs;
          }
        },
        onStateChangedConcurrently: () => {
          notify({
            message: STATE_CHANGED_CONCURRENTLY_NOTICE,
            tone: 'info',
          });
        },
      });

      if (!saveResult.ok) {
        // BUG-254: a save refused at the deadline can still be graded in
        // the final flush. Exclude the time spent waiting for that refusal.
        if (isExamExpiryDraftSaveConflict(saveResult)) {
          await input.onExamServerExpiry?.(draft);
        }
        return saveResult;
      }

      // The learner may have chosen again since this save began.
      if (unsavedChoiceIdRef.current === unsavedChoiceId) {
        unsavedChoiceIdRef.current = null;
      }

      if (!selectedChoiceId) {
        currentExamDraftEnteredAtRef.current = nowMs;
      }

      return { ok: true };
    }, [
      input.isMounted,
      input.isExamExpiring,
      forThisVisit,
      input.onExamEnded,
      input.onExamServerExpiry,
      input.saveExamDraftAnswerFn,
      input.sessionId,
      examQuestion,
      readExamDraft,
      selectedChoiceId,
      notify,
      setLoadState,
      setQuestion,
    ]);

  // Review & Submit waits for this save. Like Next, it runs in the foreground,
  // so the choices are disabled meanwhile and no later one is dropped.
  const saveCurrentExamDraftInForeground = useCallback(
    () => runInForeground(saveCurrentExamDraft),
    [saveCurrentExamDraft, runInForeground],
  );

  const recoverServerExpiredExam = useCallback(async (): Promise<void> => {
    if (!input.onExamServerExpiry) return;
    await input.onExamServerExpiry(getCurrentExamDraft());
  }, [getCurrentExamDraft, input.onExamServerExpiry]);

  const onNavigateQuestion = useCallback(
    (questionId: string): void => {
      // Without a question, ready would read as "No more questions found."
      if (!question) setLoadState({ status: 'loading' });
      void runInForeground(() =>
        runReportedAsyncAction({
          run: async () => {
            const saveResult = await saveCurrentExamDraft();
            if (!saveResult.ok) return;

            await loadNextQuestion({
              ...loadQuestionConfig,
              questionId,
            });
          },
          onUnhandledError: (error) => {
            reportClientError(error, {
              component: 'UsePracticeSessionQuestionFlow',
              action: 'navigateQuestion',
            });
          },
        }),
      );
    },
    [
      loadQuestionConfig,
      question,
      saveCurrentExamDraft,
      setLoadState,
      runInForeground,
    ],
  );

  const onNextQuestion = useCallback((): void => {
    const fromIndex = (() => {
      const questionIndex = question?.session?.index;
      if (typeof questionIndex === 'number') return questionIndex;

      if (typeof sessionInfo?.index === 'number') return sessionInfo.index;

      return undefined;
    })();

    void runInForeground(() =>
      runReportedAsyncAction({
        run: async () => {
          const saveResult = await saveCurrentExamDraft();
          if (!saveResult.ok) return;

          await loadNextQuestion({
            ...loadQuestionConfig,
            fromIndex,
          });
        },
        onUnhandledError: (error) => {
          reportClientError(error, {
            component: 'UsePracticeSessionQuestionFlow',
            action: 'nextQuestion',
          });
        },
      }),
    );
  }, [
    loadQuestionConfig,
    question?.session?.index,
    saveCurrentExamDraft,
    sessionInfo?.index,
    runInForeground,
  ]);

  const commitChoice = useCallback(
    (choiceId: string | null): Promise<SubmitAnswerOutput | null> => {
      if (commitInFlightRef.current) return Promise.resolve(null);

      // `onSuccess` is invoked synchronously within submitAnswerForQuestion before the promise resolves,
      // ensuring `captured` is populated before `.then(() => captured)` runs.
      let captured: SubmitAnswerOutput | null = null;

      const commit = runInForeground(() =>
        runReportedAsyncAction({
          run: () =>
            submitAnswerForQuestion({
              sessionId: input.sessionId,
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
              onSuccess: (result) => {
                captured = result;
              },
              recoverSession: input.recoverSession,
              // ADR-021 §3: a not-found answer reloads the item, which shows the
              // notice if the question became unavailable while open.
              reload: loadQuestionConfig,
              createRequestSequenceId,
              isLatestRequest,
              isMounted,
            }),
          onUnhandledError: (error) => {
            reportClientError(error, {
              component: 'UsePracticeSessionQuestionFlow',
              action: 'submitAnswer',
            });
          },
        }),
      ).finally(() => {
        commitInFlightRef.current = null;
      });
      commitInFlightRef.current = commit;
      return commit.then(() => captured);
    },
    [
      createRequestSequenceId,
      createIdempotencyKey,
      input.sessionId,
      input.submitAnswerFn,
      input.recoverSession,
      isLatestRequest,
      isMounted,
      loadQuestionConfig,
      question,
      questionLoadedAt,
      submitRequestToken,
      setLoadState,
      setSubmitRequestToken,
      setSubmitResult,
      runInForeground,
    ],
  );

  const onSubmit = useCallback(
    (options: SubmitOptions = {}): Promise<SubmitAnswerOutput | null> => {
      const shouldBlockExamCommit =
        question?.session?.mode === 'exam' && options.allowExamCommit !== true;

      if (isPending || !canSubmit || shouldBlockExamCommit) {
        return Promise.resolve(null);
      }
      return commitChoice(selectedChoiceId);
    },
    [
      canSubmit,
      commitChoice,
      isPending,
      question?.session?.mode,
      selectedChoiceId,
    ],
  );

  const onSelectChoice = useCallback(
    (choiceId: string, origin: ChoiceSelectionOrigin): void => {
      if (isPending || commitInFlightRef.current) return;

      const changed = selectChoice(choiceId);
      if (!changed) return;
      if (question?.session?.mode === 'exam') {
        unsavedChoiceIdRef.current = choiceId;
        return;
      }
      if (!shouldCommitChoiceSelection(origin)) return;

      void commitChoice(choiceId);
    },
    [commitChoice, isPending, question?.session?.mode, selectChoice],
  );

  return {
    sessionInfo,
    sessionMode,
    setSessionMode,
    loadState,
    question,
    unavailableItem,
    selectedChoiceId,
    isAnswered,
    submitResult,
    isPending,
    canSubmit,
    applySessionInfo,
    setLoadState,
    resetQuestionState,
    onTryAgain,
    onNextQuestion,
    onNavigateQuestion,
    onSelectChoice,
    onSubmit,
    saveCurrentExamDraft: saveCurrentExamDraftInForeground,
    getCurrentExamDraft,
    recoverServerExpiredExam,
  };
}
