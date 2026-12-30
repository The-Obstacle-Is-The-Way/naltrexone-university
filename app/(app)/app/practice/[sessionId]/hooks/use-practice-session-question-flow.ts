'use client';

// WHY large-file: this hook owns the coupled practice-session question flow state machine; splitting it would scatter timing, draft, navigation, and answer-submission invariants.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createLoadNextQuestionAction,
  loadNextQuestion,
  submitAnswerForQuestion,
  type UnavailableSessionItem,
} from '@/app/(app)/app/practice/[sessionId]/practice-session-page-logic';
import type { LoadState } from '@/app/(app)/app/practice/practice-page-logic';
import {
  type EndedSessionConflictRecovery,
  type ExamDraftAnswer,
  type ExamDraftSaveResult,
  isExamExpiryDraftSaveConflict,
  maybeSaveDraftBeforeNavigation,
  type NullQuestionRecovery,
  STATE_CHANGED_CONCURRENTLY_NOTICE,
} from '@/app/(app)/app/practice/shared/question-flow-actions';
import { useQuestionFlowCore } from '@/app/(app)/app/practice/shared/use-question-flow-core';
import { runTransitionedAsyncAction } from '@/app/(app)/app/shared/transitioned-async-action';
import {
  type ChoiceSelectionOrigin,
  shouldCommitChoiceSelection,
} from '@/components/question/choice-selection';
import { useNotification } from '@/components/ui/notification-provider';
import { reportClientError } from '@/lib/report-client-error';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import type { SaveExamDraftAnswerOutput } from '@/src/adapters/controllers/practice-controller';
import type {
  GetNextQuestionOutput,
  NextQuestion,
} from '@/src/application/use-cases/get-next-question';
import type { SubmitAnswerOutput } from '@/src/application/use-cases/submit-answer';

export type UsePracticeSessionQuestionFlowInput = {
  sessionId: string;
  autoload?: boolean;
  isMounted: () => boolean;
  getNextQuestionFn: (
    input: unknown,
  ) => Promise<ActionResult<GetNextQuestionOutput>>;
  submitAnswerFn: (input: unknown) => Promise<ActionResult<SubmitAnswerOutput>>;
  saveExamDraftAnswerFn: (
    input: unknown,
  ) => Promise<ActionResult<SaveExamDraftAnswerOutput>>;
  onExamServerExpiry?: (
    finalDraftAnswer: ExamDraftAnswer | null,
  ) => Promise<void>;
  recoverEndedSessionConflict?: EndedSessionConflictRecovery | undefined;
};

type SubmitOptions = {
  allowExamCommit?: boolean;
};

type TryAgainOptions = {
  recoverNullQuestion?: NullQuestionRecovery | undefined;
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
  submitResult: SubmitAnswerOutput | null;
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
  onTryAgain: (options?: TryAgainOptions) => void;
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
    startTransition,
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
  const currentExamDraftCumulativeMsRef = useRef(0);
  const commitInFlightRef = useRef(false);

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
      getNextQuestionFn: input.getNextQuestionFn,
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
      recoverEndedSessionConflict: input.recoverEndedSessionConflict,
      createRequestSequenceId,
      isLatestRequest,
      isMounted,
    }),
    [
      input.sessionId,
      input.getNextQuestionFn,
      input.recoverEndedSessionConflict,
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

  const onTryAgain = useMemo(
    () =>
      createLoadNextQuestionAction({
        startTransition,
        ...loadQuestionConfig,
      }),
    [loadQuestionConfig, startTransition],
  );

  // Load the first question on mount and whenever the sessionId changes.
  useEffect(() => {
    if (input.autoload === false) return;
    onTryAgain();
  }, [input.autoload, onTryAgain]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: sessionId changes must clear session-scoped draft refs.
  useEffect(() => {
    savedExamDraftMsRef.current.clear();
    currentExamDraftEnteredAtRef.current = null;
    currentExamDraftCumulativeMsRef.current = 0;
  }, [input.sessionId]);

  useEffect(() => {
    if (question?.session?.mode !== 'exam') {
      currentExamDraftEnteredAtRef.current = null;
      currentExamDraftCumulativeMsRef.current = 0;
      return;
    }

    const serverDraftSelectedChoiceId =
      question.session.draftSelectedChoiceId ?? null;
    const serverDraftCumulativeMs = question.session.draftCumulativeMs ?? 0;
    const draftCumulativeMs =
      serverDraftSelectedChoiceId !== null || serverDraftCumulativeMs > 0
        ? serverDraftCumulativeMs
        : (savedExamDraftMsRef.current.get(question.questionId) ?? 0);

    savedExamDraftMsRef.current.set(question.questionId, draftCumulativeMs);
    currentExamDraftCumulativeMsRef.current = draftCumulativeMs;
    currentExamDraftEnteredAtRef.current = Date.now();
  }, [
    question?.questionId,
    question?.session?.mode,
    question?.session?.draftSelectedChoiceId,
    question?.session?.draftCumulativeMs,
  ]);

  const resetQuestionState = useCallback(() => {
    setSessionInfo(null);
    setQuestion(null);
    setUnavailableItem(null);
    setSubmitResult(null);
    setSelectedChoiceId(null);
    savedExamDraftMsRef.current.clear();
    currentExamDraftEnteredAtRef.current = null;
    currentExamDraftCumulativeMsRef.current = 0;
  }, [setQuestion, setSelectedChoiceId, setSubmitResult]);

  const saveCurrentExamDraft =
    useCallback(async (): Promise<ExamDraftSaveResult> => {
      // `=== 'exam'` on the optional chain narrows both `question` and
      // `question.session` to non-null for the body below (drops the `?.`).
      if (question?.session?.mode !== 'exam') return { ok: true };

      const currentQuestion = question;
      const currentSession = question.session;
      const nowMs = Date.now();
      const enteredAtMs = currentExamDraftEnteredAtRef.current;
      const elapsedMs =
        enteredAtMs === null ? 0 : Math.max(0, nowMs - enteredAtMs);
      const currentCumulativeMs =
        currentExamDraftCumulativeMsRef.current + elapsedMs;
      const unsavedChoiceId = unsavedChoiceIdRef.current;

      const saveResult = await maybeSaveDraftBeforeNavigation({
        sessionId: input.sessionId,
        question: currentQuestion,
        unsavedChoiceId,
        currentCumulativeMs,
        lastSavedDraftCumulativeMs:
          savedExamDraftMsRef.current.get(currentQuestion.questionId) ??
          currentSession.draftCumulativeMs ??
          0,
        saveExamDraftAnswerFn: input.saveExamDraftAnswerFn,
        setLoadState,
        onSaved: (draft) => {
          savedExamDraftMsRef.current.set(draft.questionId, draft.cumulativeMs);
          if (draft.questionId === currentQuestion.questionId) {
            setQuestion({
              ...currentQuestion,
              session: {
                ...currentSession,
                draftSelectedChoiceId: draft.selectedChoiceId,
                draftCumulativeMs: draft.cumulativeMs,
              },
            });
            currentExamDraftCumulativeMsRef.current = draft.cumulativeMs;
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

      if (!saveResult.ok) return saveResult;

      // The learner may have chosen again since this save began.
      if (unsavedChoiceIdRef.current === unsavedChoiceId) {
        unsavedChoiceIdRef.current = null;
      }

      if (!selectedChoiceId) {
        currentExamDraftEnteredAtRef.current = nowMs;
      }

      return { ok: true };
    }, [
      input.saveExamDraftAnswerFn,
      input.sessionId,
      question,
      selectedChoiceId,
      notify,
      setLoadState,
      setQuestion,
    ]);

  // Review & Submit waits for this save. Like Next, it runs as a transition, so
  // the choices are disabled meanwhile and no later one is dropped.
  const saveCurrentExamDraftInTransition = useCallback(
    () =>
      new Promise<ExamDraftSaveResult>((resolve, reject) => {
        startTransition(async () => {
          await saveCurrentExamDraft().then(resolve, reject);
        });
      }),
    [saveCurrentExamDraft, startTransition],
  );

  // BUG-254: the single candidate draft for the question currently on-screen.
  // The exam-expiry finalize path forwards this so the server can grade the
  // selection visible at timer expiry, even when the deadline rejects the save.
  // Only an unsaved choice is sent, so it cannot replace a newer one from
  // another tab.
  const getCurrentExamDraft = useCallback<
    UsePracticeSessionQuestionFlowOutput['getCurrentExamDraft']
  >(() => {
    if (question?.session?.mode !== 'exam') return null;

    const nowMs = Date.now();
    const enteredAtMs = currentExamDraftEnteredAtRef.current;
    const elapsedMs =
      enteredAtMs === null ? 0 : Math.max(0, nowMs - enteredAtMs);
    const cumulativeMs = currentExamDraftCumulativeMsRef.current + elapsedMs;

    return {
      questionId: question.questionId,
      selectedChoiceId: unsavedChoiceIdRef.current,
      cumulativeMs,
    };
  }, [question]);

  const recoverServerExpiredExam = useCallback(async (): Promise<void> => {
    if (!input.onExamServerExpiry) return;
    await input.onExamServerExpiry(getCurrentExamDraft());
  }, [getCurrentExamDraft, input.onExamServerExpiry]);

  const onNavigateQuestion = useCallback(
    (questionId: string): void => {
      void runTransitionedAsyncAction({
        startTransition,
        run: async () => {
          const saveResult = await saveCurrentExamDraft();
          if (!saveResult.ok) {
            if (isExamExpiryDraftSaveConflict(saveResult)) {
              await recoverServerExpiredExam();
            }
            return;
          }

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
      });
    },
    [
      loadQuestionConfig,
      recoverServerExpiredExam,
      saveCurrentExamDraft,
      startTransition,
    ],
  );

  const onNextQuestion = useCallback((): void => {
    const fromIndex = (() => {
      const questionIndex = question?.session?.index;
      if (typeof questionIndex === 'number') return questionIndex;

      if (typeof sessionInfo?.index === 'number') return sessionInfo.index;

      return undefined;
    })();

    void runTransitionedAsyncAction({
      startTransition,
      run: async () => {
        const saveResult = await saveCurrentExamDraft();
        if (!saveResult.ok) {
          if (isExamExpiryDraftSaveConflict(saveResult)) {
            await recoverServerExpiredExam();
          }
          return;
        }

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
    });
  }, [
    loadQuestionConfig,
    question?.session?.index,
    recoverServerExpiredExam,
    saveCurrentExamDraft,
    sessionInfo?.index,
    startTransition,
  ]);

  const commitChoice = useCallback(
    (choiceId: string | null): Promise<SubmitAnswerOutput | null> => {
      if (commitInFlightRef.current) return Promise.resolve(null);

      // `onSuccess` is invoked synchronously within submitAnswerForQuestion before the promise resolves,
      // ensuring `captured` is populated before `.then(() => captured)` runs.
      let captured: SubmitAnswerOutput | null = null;

      commitInFlightRef.current = true;
      return runTransitionedAsyncAction({
        startTransition,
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
            recoverEndedSessionConflict: input.recoverEndedSessionConflict,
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
      })
        .then(() => captured)
        .finally(() => {
          commitInFlightRef.current = false;
        });
    },
    [
      createRequestSequenceId,
      createIdempotencyKey,
      input.sessionId,
      input.submitAnswerFn,
      input.recoverEndedSessionConflict,
      isLatestRequest,
      isMounted,
      loadQuestionConfig,
      question,
      questionLoadedAt,
      submitRequestToken,
      setLoadState,
      setSubmitRequestToken,
      setSubmitResult,
      startTransition,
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
    saveCurrentExamDraft: saveCurrentExamDraftInTransition,
    getCurrentExamDraft,
    recoverServerExpiredExam,
  };
}
