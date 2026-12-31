import type { LoadState } from '@/app/(app)/app/practice/practice-page-logic';
import {
  type EndedSessionConflictRecovery,
  type ExamDraftAnswer,
  getActionResultPracticeSessionConflictReason,
  type NullQuestionRecovery,
  runLoadQuestionFlow,
  runSubmitAnswerFlow,
} from '@/app/(app)/app/practice/shared/question-flow-actions';
import {
  getActionResultErrorMessage,
  getThrownErrorMessage,
} from '@/app/(app)/app/shared/error-message-helpers';
import {
  mintRequestKey,
  resolveRequestKey,
} from '@/app/(app)/app/shared/idempotency-request-key';
import {
  type SubmitAnswerRequestToken,
  submitAnswerRequestFingerprint,
} from '@/app/(app)/app/shared/submit-answer-request-key';
import {
  STANDARD_MUTATION_TIMEOUT_MS,
  STANDARD_READ_TIMEOUT_MS,
} from '@/app/(app)/app/shared/timeout-tiers';
import { reportClientError } from '@/lib/report-client-error';
import { withTimeout } from '@/lib/with-timeout';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import type {
  EndPracticeSessionOutput,
  FinalizeExamAnswersOutput,
  GetPracticeSessionReviewOutput,
  GetPracticeSessionSummaryOutput,
} from '@/src/adapters/controllers/practice-controller';
import { PracticeSessionConflictReasons } from '@/src/application/errors';
import type {
  GetNextQuestionOutput,
  NextQuestion,
  UnavailableSessionQuestion,
} from '@/src/application/use-cases/get-next-question';
import type { SubmitAnswerOutput } from '@/src/application/use-cases/submit-answer';

// WHY: This file exceeds the 300-line soft guideline intentionally.
// Biome's line limit covers test files only; DEBT-224 keeps 300 lines as the design guideline.
// It is a deep module (Ousterhout) with a single responsibility: orchestrate practice-session question lifecycle flows (load, submit, auto-advance, end session, and review loading effects).
// Splitting would separate tightly coupled async state-transition logic and increase race-condition risk between idempotency, timeout, and mounted-state guards.
// Reviewed in DEBT-224 audit (2026-02-18).
const END_SESSION_TIMEOUT_MS = STANDARD_MUTATION_TIMEOUT_MS;
const SESSION_REVIEW_TIMEOUT_MS = STANDARD_READ_TIMEOUT_MS;
type SessionIdInput = { sessionId: string };
type LoadNextQuestionOptions = {
  recoverNullQuestion?: NullQuestionRecovery | undefined;
};
type EndPracticeSessionActionInput = SessionIdInput & {
  idempotencyKey?: string;
  finalDraftAnswer?: ExamDraftAnswer;
  onlyIfExpired?: boolean;
};
type PracticeSessionFinalizationOutput =
  | EndPracticeSessionOutput
  | FinalizeExamAnswersOutput
  | GetPracticeSessionSummaryOutput;

export async function loadNextQuestion(input: {
  sessionId: string;
  questionId?: string | undefined;
  fromIndex?: number | undefined;
  getNextQuestionFn: (
    input: unknown,
  ) => Promise<ActionResult<GetNextQuestionOutput>>;
  nowMs: () => number;
  setLoadState: (state: LoadState) => void;
  setSelectedChoiceId: (choiceId: string | null) => void;
  setSubmitResult: (result: SubmitAnswerOutput | null) => void;
  setSubmitRequestToken: (token: SubmitAnswerRequestToken | null) => void;
  setQuestionLoadedAt: (loadedAtMs: number | null) => void;
  setQuestion: (question: NextQuestion | null) => void;
  setSessionInfo: (info: NextQuestion['session']) => void;
  /**
   * The current item when its question became unavailable since the session
   * began (ADR-022 Decision 5).
   */
  setUnavailableItem: (item: UnavailableSessionItem | null) => void;
  recoverNullQuestion?: NullQuestionRecovery | undefined;
  recoverEndedSessionConflict?: EndedSessionConflictRecovery | undefined;
  createRequestSequenceId: () => number;
  isLatestRequest: (requestId: number) => boolean;
  isExamExpiring?: (() => boolean) | undefined;
  isMounted?: (() => boolean) | undefined;
}): Promise<void> {
  return runLoadQuestionFlow({
    requestInput: {
      sessionId: input.sessionId,
      ...(typeof input.questionId === 'string'
        ? { questionId: input.questionId }
        : {}),
      ...(typeof input.fromIndex === 'number'
        ? { fromIndex: input.fromIndex }
        : {}),
    },
    getQuestionFn: input.getNextQuestionFn,
    nowMs: input.nowMs,
    setLoadState: input.setLoadState,
    setSelectedChoiceId: input.setSelectedChoiceId,
    setSubmitResult: input.setSubmitResult,
    setSubmitRequestToken: input.setSubmitRequestToken,
    setQuestionLoadedAt: input.setQuestionLoadedAt,
    // ADR-021 §3: an unavailable item has its place in the session but no
    // content, so it is recorded apart from the question (Pattern Registry F-11).
    setQuestion: (loaded) => {
      if (loaded && 'unavailable' in loaded) {
        input.setUnavailableItem({
          questionId: loaded.questionId,
          availability: loaded.availability,
          countsIfEndedNow: loaded.countsIfEndedNow,
        });
        input.setQuestion(null);
        return;
      }
      input.setUnavailableItem(null);
      input.setQuestion(loaded);
    },
    onLoaded: (loaded) => {
      if (!loaded?.session) return;
      input.setSessionInfo(loaded.session);
    },
    recoverNullQuestion: input.recoverNullQuestion,
    recoverEndedSessionConflict: input.recoverEndedSessionConflict,
    createRequestSequenceId: input.createRequestSequenceId,
    isLatestRequest: input.isLatestRequest,
    isExamExpiring: input.isExamExpiring,
    isMounted: input.isMounted,
  });
}

export function createLoadNextQuestionAction(input: {
  sessionId: string;
  fromIndex?: number | undefined;
  startTransition: (fn: () => void) => void;
  getNextQuestionFn: (
    input: unknown,
  ) => Promise<ActionResult<GetNextQuestionOutput>>;
  nowMs: () => number;
  setLoadState: (state: LoadState) => void;
  setSelectedChoiceId: (choiceId: string | null) => void;
  setSubmitResult: (result: SubmitAnswerOutput | null) => void;
  setSubmitRequestToken: (token: SubmitAnswerRequestToken | null) => void;
  setQuestionLoadedAt: (loadedAtMs: number | null) => void;
  setQuestion: (question: NextQuestion | null) => void;
  setSessionInfo: (info: NextQuestion['session']) => void;
  setUnavailableItem: (item: UnavailableSessionItem | null) => void;
  recoverEndedSessionConflict?: EndedSessionConflictRecovery | undefined;
  createRequestSequenceId: () => number;
  isLatestRequest: (requestId: number) => boolean;
  isExamExpiring?: (() => boolean) | undefined;
  isMounted?: (() => boolean) | undefined;
}): (options?: LoadNextQuestionOptions) => void {
  return (options) => {
    input.startTransition(() => {
      void loadNextQuestion({
        ...input,
        recoverNullQuestion: options?.recoverNullQuestion,
      });
    });
  };
}

/** What a session needs to reload its current item (ADR-021 §3). */
/** An active session's item whose question became unavailable (F-11). */
export type UnavailableSessionItem = Pick<
  UnavailableSessionQuestion,
  'questionId' | 'availability' | 'countsIfEndedNow'
>;

export type SessionQuestionReload = Omit<
  Parameters<typeof loadNextQuestion>[0],
  'questionId' | 'fromIndex'
>;

// ADR-021 §3: a not-found answer may mean the question became unavailable
// while it was open. Ask for the item first; only if it comes back unavailable
// does the page load it, so any other not-found answer keeps its error
// untouched.
async function reloadUnavailableQuestion(
  reload: SessionQuestionReload,
  questionId: string,
): Promise<boolean> {
  let probe: Awaited<ReturnType<SessionQuestionReload['getNextQuestionFn']>>;
  try {
    probe = await reload.getNextQuestionFn({
      sessionId: reload.sessionId,
      questionId,
    });
  } catch {
    return false;
  }
  if (!probe.ok || !probe.data || !('unavailable' in probe.data)) return false;
  await loadNextQuestion({ ...reload, questionId });
  return true;
}

export async function submitAnswerForQuestion(input: {
  sessionId: string;
  question: NextQuestion | null;
  selectedChoiceId: string | null;
  questionLoadedAtMs: number | null;
  submitRequestToken: SubmitAnswerRequestToken | null;
  createIdempotencyKey: () => string;
  setSubmitRequestToken: (token: SubmitAnswerRequestToken | null) => void;
  submitAnswerFn: (input: unknown) => Promise<ActionResult<SubmitAnswerOutput>>;
  nowMs: () => number;
  setLoadState: (state: LoadState) => void;
  setSubmitResult: (result: SubmitAnswerOutput | null) => void;
  onSuccess?: ((result: SubmitAnswerOutput) => void) | undefined;
  recoverEndedSessionConflict?: EndedSessionConflictRecovery | undefined;
  /** Reloads the item after a not-found answer (ADR-021 §3). */
  reload?: SessionQuestionReload | undefined;
  createRequestSequenceId: () => number;
  isLatestRequest: (requestId: number) => boolean;
  isMounted?: (() => boolean) | undefined;
}): Promise<void> {
  if (!input.question || !input.selectedChoiceId) return;

  const fingerprintQuestionId = input.question.questionId;
  const reload = input.reload;
  const fingerprint = submitAnswerRequestFingerprint({
    questionId: fingerprintQuestionId,
    selectedChoiceId: input.selectedChoiceId,
    sessionId: input.sessionId,
  });
  const requestIdempotencyKey = resolveRequestKey(
    input.submitRequestToken,
    fingerprint,
    input.createIdempotencyKey,
    input.setSubmitRequestToken,
  );

  return runSubmitAnswerFlow({
    question: input.question,
    selectedChoiceId: input.selectedChoiceId,
    questionLoadedAtMs: input.questionLoadedAtMs,
    submitIdempotencyKey: requestIdempotencyKey ?? null,
    submitAnswerFn: input.submitAnswerFn,
    buildSubmitInput: ({
      question,
      selectedChoiceId,
      idempotencyKey,
      timeSpentSeconds,
    }) => ({
      questionId: question.questionId,
      choiceId: selectedChoiceId,
      sessionId: input.sessionId,
      idempotencyKey: idempotencyKey ?? undefined,
      timeSpentSeconds,
    }),
    nowMs: input.nowMs,
    setLoadState: input.setLoadState,
    setSubmitResult: input.setSubmitResult,
    onSuccess: (result) => {
      input.setSubmitRequestToken(null);
      input.onSuccess?.(result);
    },
    rotateIdempotencyKey: () => {
      mintRequestKey(
        input.createIdempotencyKey,
        fingerprint,
        input.setSubmitRequestToken,
      );
    },
    recoverEndedSessionConflict: input.recoverEndedSessionConflict,
    recoverQuestionNotFound: reload
      ? () => reloadUnavailableQuestion(reload, fingerprintQuestionId)
      : undefined,
    createRequestSequenceId: input.createRequestSequenceId,
    isLatestRequest: input.isLatestRequest,
    isMounted: input.isMounted,
  });
}

export async function endSession(input: {
  sessionId: string;
  endSessionIdempotencyKey: string;
  finalDraftAnswer?: ExamDraftAnswer | undefined;
  onlyIfExpired?: boolean | undefined;
  onExamEnded?: (() => void) | undefined;
  finalizeSessionFn: (
    input: EndPracticeSessionActionInput,
  ) => Promise<ActionResult<PracticeSessionFinalizationOutput>>;
  getPracticeSessionSummaryFn: (
    input: SessionIdInput,
  ) => Promise<ActionResult<GetPracticeSessionSummaryOutput>>;
  setLoadState: (state: LoadState) => void;
  setSummary: (summary: PracticeSessionFinalizationOutput | null) => void;
  resetQuestionState: () => void;
  rotateIdempotencyKey?: (() => void) | undefined;
  isMounted?: (() => boolean) | undefined;
}): Promise<boolean> {
  const isMounted = input.isMounted ?? (() => true);

  input.setLoadState({ status: 'loading' });

  let res: ActionResult<PracticeSessionFinalizationOutput>;
  try {
    res = await withTimeout(
      input.finalizeSessionFn({
        sessionId: input.sessionId,
        idempotencyKey: input.endSessionIdempotencyKey,
        ...(input.onlyIfExpired ? { onlyIfExpired: true } : {}),
        ...(input.finalDraftAnswer
          ? { finalDraftAnswer: input.finalDraftAnswer }
          : {}),
      }),
      END_SESSION_TIMEOUT_MS,
    );
  } catch (error) {
    if (!isMounted()) return false;

    reportClientError(error, {
      component: 'PracticeSessionPageLogic',
      action: 'endSession',
    });
    input.setLoadState({
      status: 'error',
      message: getThrownErrorMessage(error),
    });
    return false;
  }
  if (!isMounted()) return false;
  if (!res.ok) {
    let recoveryErrorMessage: string | null = null;
    const practiceSessionConflictReason =
      getActionResultPracticeSessionConflictReason(res);
    if (
      practiceSessionConflictReason ===
        PracticeSessionConflictReasons.AlreadyEnded &&
      input.onExamEnded
    ) {
      // The server has confirmed completion. Only the results read can fail now.
      input.onExamEnded();
      return true;
    }
    if (
      practiceSessionConflictReason ===
      PracticeSessionConflictReasons.ExamNotExpired
    ) {
      input.setLoadState({ status: 'ready' });
      return false;
    }
    const isLegacyReasonlessConflict =
      res.error.code === 'CONFLICT' && res.error.details?.reason === undefined;
    const shouldAttemptSessionRecovery =
      practiceSessionConflictReason !== undefined || isLegacyReasonlessConflict;

    if (shouldAttemptSessionRecovery) {
      try {
        const summaryRes = await withTimeout(
          input.getPracticeSessionSummaryFn({
            sessionId: input.sessionId,
          }),
          END_SESSION_TIMEOUT_MS,
        );
        if (!isMounted()) return false;
        if (summaryRes.ok) {
          input.setSummary(summaryRes.data);
          input.resetQuestionState();
          input.setLoadState({ status: 'ready' });
          return true;
        }

        recoveryErrorMessage = getActionResultErrorMessage(summaryRes);
      } catch (error) {
        if (!isMounted()) return false;
        reportClientError(error, {
          component: 'PracticeSessionPageLogic',
          action: 'getPracticeSessionSummary',
        });
        recoveryErrorMessage = getThrownErrorMessage(error);
      }
    }

    if (res.error.code === 'CONFLICT' && !shouldAttemptSessionRecovery) {
      input.setLoadState({
        status: 'error',
        message: getActionResultErrorMessage(res),
      });
      return false;
    }

    input.rotateIdempotencyKey?.();
    input.setLoadState({
      status: 'error',
      message: recoveryErrorMessage ?? getActionResultErrorMessage(res),
    });
    return false;
  }

  input.setSummary(res.data);
  input.resetQuestionState();
  input.setLoadState({ status: 'ready' });
  return true;
}

export function createNavigatorEffect(input: {
  summary: EndPracticeSessionOutput | null;
  isInReviewStage: boolean;
  sessionInfo: NextQuestion['session'];
  sessionId: string;
  getPracticeSessionReviewFn: (
    input: SessionIdInput,
  ) => Promise<ActionResult<GetPracticeSessionReviewOutput>>;
  setNavigator: (navigator: GetPracticeSessionReviewOutput | null) => void;
  setNavigatorLoadState: (state: LoadState) => void;
  isMounted?: () => boolean;
}): () => void {
  const isMounted = input.isMounted ?? (() => true);

  if (input.summary || input.isInReviewStage || !input.sessionInfo) {
    input.setNavigator(null);
    input.setNavigatorLoadState({ status: 'idle' });
    return () => {};
  }

  let mounted = true;
  input.setNavigatorLoadState({ status: 'loading' });

  void (async () => {
    let res: Awaited<ReturnType<typeof input.getPracticeSessionReviewFn>>;
    try {
      res = await withTimeout(
        input.getPracticeSessionReviewFn({
          sessionId: input.sessionId,
        }),
        SESSION_REVIEW_TIMEOUT_MS,
      );
    } catch (error) {
      if (!mounted || !isMounted()) return;
      reportClientError(error, {
        component: 'PracticeSessionPageLogic',
        action: 'loadNavigator',
      });
      input.setNavigator(null);
      input.setNavigatorLoadState({
        status: 'error',
        message: getThrownErrorMessage(error),
      });
      return;
    }
    if (!mounted || !isMounted()) return;
    if (!res.ok) {
      input.setNavigator(null);
      input.setNavigatorLoadState({
        status: 'error',
        message: getActionResultErrorMessage(res),
      });
      return;
    }

    input.setNavigator(res.data);
    input.setNavigatorLoadState({ status: 'ready' });
  })();

  return () => {
    mounted = false;
  };
}

export function createSummaryReviewEffect(input: {
  summary: EndPracticeSessionOutput | null;
  sessionId: string;
  getPracticeSessionReviewFn: (
    input: SessionIdInput,
  ) => Promise<ActionResult<GetPracticeSessionReviewOutput>>;
  setSummaryReview: (review: GetPracticeSessionReviewOutput | null) => void;
  setSummaryReviewLoadState: (state: LoadState) => void;
  isMounted?: () => boolean;
}): () => void {
  const isMounted = input.isMounted ?? (() => true);

  if (!input.summary) {
    input.setSummaryReview(null);
    input.setSummaryReviewLoadState({ status: 'idle' });
    return () => {};
  }

  let mounted = true;
  input.setSummaryReview(null);
  input.setSummaryReviewLoadState({ status: 'loading' });

  void (async () => {
    let res: Awaited<ReturnType<typeof input.getPracticeSessionReviewFn>>;
    try {
      res = await withTimeout(
        input.getPracticeSessionReviewFn({
          sessionId: input.sessionId,
        }),
        SESSION_REVIEW_TIMEOUT_MS,
      );
    } catch (error) {
      if (!mounted || !isMounted()) return;
      reportClientError(error, {
        component: 'PracticeSessionPageLogic',
        action: 'loadSummaryReview',
      });
      input.setSummaryReviewLoadState({
        status: 'error',
        message: getThrownErrorMessage(error),
      });
      return;
    }
    if (!mounted || !isMounted()) return;
    if (!res.ok) {
      input.setSummaryReviewLoadState({
        status: 'error',
        message: getActionResultErrorMessage(res),
      });
      return;
    }

    input.setSummaryReview(res.data);
    input.setSummaryReviewLoadState({ status: 'ready' });
  })();

  return () => {
    mounted = false;
  };
}
