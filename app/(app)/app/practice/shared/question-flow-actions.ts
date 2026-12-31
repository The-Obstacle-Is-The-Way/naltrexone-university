import {
  getActionResultErrorMessage,
  getThrownErrorMessage,
} from '@/app/(app)/app/shared/error-message-helpers';
import type { AsyncLoadStateWithIdle } from '@/app/(app)/app/shared/load-state';
import type { SubmitAnswerRequestToken } from '@/app/(app)/app/shared/submit-answer-request-key';
import {
  STANDARD_MUTATION_TIMEOUT_MS,
  STANDARD_READ_TIMEOUT_MS,
} from '@/app/(app)/app/shared/timeout-tiers';
import { withTimeout } from '@/lib/with-timeout';
import type {
  ActionErrorCode,
  ActionResult,
} from '@/src/adapters/controllers/action-result';
import type { SaveExamDraftAnswerOutput } from '@/src/adapters/controllers/practice-controller';
import {
  IdempotentActionNames,
  isConcurrentRequestInProgressError,
  rotateIdempotencyKeyAfterDeterminateError,
} from '@/src/adapters/controllers/shared/idempotency-error-policy';
import {
  type ApplicationConflictReason,
  isApplicationConflictReason,
  isPracticeSessionConflictReason,
  type PracticeSessionConflictReason,
  PracticeSessionConflictReasons,
} from '@/src/application/errors';
import type { SubmitAnswerOutput } from '@/src/application/use-cases/submit-answer';
import { MS_PER_SECOND } from '@/src/domain/services';

const LOAD_QUESTION_TIMEOUT_MS = STANDARD_READ_TIMEOUT_MS;
const SAVE_DRAFT_TIMEOUT_MS = STANDARD_MUTATION_TIMEOUT_MS;
const SUBMIT_ANSWER_TIMEOUT_MS = STANDARD_MUTATION_TIMEOUT_MS;
export const STATE_CHANGED_CONCURRENTLY_NOTICE =
  'That question changed in another tab. Please try again.';

export type RequestSequencingHooks = {
  createRequestSequenceId: () => number;
  isLatestRequest: (requestId: number) => boolean;
};

export type SessionRecovery = (input: {
  reason: 'empty' | 'ended' | 'review-ended';
  canCommit: () => boolean;
}) => Promise<boolean>;

export type ExamDraftAnswer = {
  questionId: string;
  selectedChoiceId: string | null;
  cumulativeMs: number;
};

export type ExamDraftSaveResult =
  | { ok: true }
  | {
      ok: false;
      code: ActionErrorCode | null;
      reason?: ApplicationConflictReason;
    };

function assertRequestSequencingHooks(input: {
  createRequestSequenceId?:
    | RequestSequencingHooks['createRequestSequenceId']
    | undefined;
  isLatestRequest?: RequestSequencingHooks['isLatestRequest'] | undefined;
}): void {
  const hasCreateRequestSequenceId =
    typeof input.createRequestSequenceId === 'function';
  const hasIsLatestRequest = typeof input.isLatestRequest === 'function';

  if (hasCreateRequestSequenceId && hasIsLatestRequest) return;

  throw new Error('Request sequencing hooks must be provided together');
}

type EndedSessionConflictRecoveryResult =
  'handled' | 'not-handled' | 'stale-request';

async function tryRecoverEndedSessionConflict(input: {
  result: ActionResult<unknown>;
  recoverSession: SessionRecovery | undefined;
  canCommit: () => boolean;
}): Promise<EndedSessionConflictRecoveryResult> {
  if (
    !input.recoverSession ||
    !isPracticeSessionAlreadyEndedActionConflict(input.result)
  ) {
    return 'not-handled';
  }

  const handled = await input.recoverSession({
    reason: 'ended',
    canCommit: input.canCommit,
  });
  if (!input.canCommit()) return 'stale-request';
  return handled ? 'handled' : 'not-handled';
}

export function buildTimeSpentSeconds(
  questionLoadedAtMs: number | null,
  nowMs: number,
): number {
  if (questionLoadedAtMs === null) return 0;

  return Math.max(0, Math.floor((nowMs - questionLoadedAtMs) / MS_PER_SECOND));
}

export async function runLoadQuestionFlow<TQuestion>(input: {
  requestInput: unknown;
  emptyReason?: 'empty' | 'ended';
  getQuestionFn: (input: unknown) => Promise<ActionResult<TQuestion | null>>;
  nowMs: () => number;
  setLoadState: (state: AsyncLoadStateWithIdle) => void;
  setSelectedChoiceId: (choiceId: string | null) => void;
  setSubmitResult: (
    result: SubmitAnswerOutput | null,
    questionId?: string | null,
  ) => void;
  setSubmitRequestToken: (token: SubmitAnswerRequestToken | null) => void;
  setQuestionLoadedAt: (loadedAtMs: number | null) => void;
  setQuestion: (question: TQuestion | null) => void;
  onLoaded?: ((question: TQuestion | null) => void) | undefined;
  recoverSession?: SessionRecovery | undefined;
  createRequestSequenceId: () => number;
  isLatestRequest: (requestId: number) => boolean;
  isExamExpiring?: (() => boolean) | undefined;
  isMounted?: (() => boolean) | undefined;
}): Promise<void> {
  assertRequestSequencingHooks(input);
  const isMounted = input.isMounted ?? (() => true);
  const requestId = input.createRequestSequenceId();
  const canCommit = () => {
    if (!isMounted()) return false;
    return input.isLatestRequest(requestId);
  };

  input.setLoadState({ status: 'loading' });
  input.setSelectedChoiceId(null);
  input.setSubmitResult(null);
  input.setSubmitRequestToken(null);
  input.setQuestionLoadedAt(null);

  let res: ActionResult<TQuestion | null>;
  try {
    res = await withTimeout(
      input.getQuestionFn(input.requestInput),
      LOAD_QUESTION_TIMEOUT_MS,
    );
  } catch (error) {
    if (!canCommit() || input.isExamExpiring?.()) return;

    input.setLoadState({
      status: 'error',
      message: getThrownErrorMessage(error),
    });
    input.setQuestion(null);
    input.setSelectedChoiceId(null);
    input.setSubmitResult(null);
    input.setSubmitRequestToken(null);
    input.setQuestionLoadedAt(null);
    input.onLoaded?.(null);
    return;
  }
  // An expired request for a specific question can itself grade the exam.
  const endedOnRead =
    input.emptyReason === 'ended' && res.ok && res.data === null;
  if (!canCommit() || (!endedOnRead && blockedByExpiry(input, res))) return;

  if (!res.ok) {
    const recovery = await tryRecoverEndedSessionConflict({
      result: res,
      recoverSession: input.recoverSession,
      canCommit,
    });
    if (recovery === 'stale-request' || recovery === 'handled') return;

    input.setLoadState({
      status: 'error',
      message: getActionResultErrorMessage(res),
    });
    input.setQuestion(null);
    input.setSelectedChoiceId(null);
    input.setSubmitResult(null);
    input.setSubmitRequestToken(null);
    input.setQuestionLoadedAt(null);
    input.onLoaded?.(null);
    return;
  }

  if (res.data === null && input.recoverSession) {
    const handled = await input.recoverSession({
      reason: input.emptyReason ?? 'empty',
      canCommit,
    });
    if (!canCommit()) return;
    if (handled) return;
  }

  input.setQuestion(res.data);
  input.setQuestionLoadedAt(res.data ? input.nowMs() : null);
  input.setSubmitRequestToken(null);
  input.onLoaded?.(res.data);
  input.setLoadState({ status: 'ready' });
}

export function createTransitionedLoadAction(input: {
  startTransition: (fn: () => void) => void;
  run: () => Promise<void>;
}): () => void {
  return () => {
    input.startTransition(() => {
      void input.run();
    });
  };
}

// At zero ignore ordinary responses, but another tab can have finished
// the exam before the queued expiry even reaches the server.
function blockedByExpiry(
  input: { isExamExpiring?: (() => boolean) | undefined },
  result: ActionResult<unknown>,
): boolean {
  return Boolean(
    input.isExamExpiring?.() &&
      !isPracticeSessionAlreadyEndedActionConflict(result),
  );
}

export function isExamExpiryDraftSaveConflict(
  result: ExamDraftSaveResult,
): boolean {
  return (
    !result.ok &&
    result.code === 'CONFLICT' &&
    result.reason === PracticeSessionConflictReasons.ExamTimeExpired
  );
}

export function getActionResultPracticeSessionConflictReason(
  result: ActionResult<unknown>,
): PracticeSessionConflictReason | undefined {
  const reason = getActionResultConflictReason(result);
  return isPracticeSessionConflictReason(reason) ? reason : undefined;
}

export function getActionResultConflictReason(
  result: ActionResult<unknown>,
): ApplicationConflictReason | undefined {
  if (result.ok) return undefined;
  const reason = result.error.details?.reason;
  return isApplicationConflictReason(reason) ? reason : undefined;
}

export function isPracticeSessionAlreadyEndedActionConflict(
  result: ActionResult<unknown>,
): boolean {
  return (
    getActionResultPracticeSessionConflictReason(result) ===
    PracticeSessionConflictReasons.AlreadyEnded
  );
}

export function isConcurrentRequestInProgressActionConflict(
  result: ActionResult<unknown>,
): boolean {
  return !result.ok && isConcurrentRequestInProgressError(result.error);
}

export async function maybeSaveDraftBeforeNavigation<
  TQuestion extends {
    questionId: string;
    session?: {
      mode?: 'tutor' | 'exam';
    } | null;
  },
>(input: {
  sessionId: string;
  question: TQuestion | null;
  /**
   * The choice the learner made here that is not saved yet. Null saves only the
   * time, so a newer choice from another tab or device stays.
   */
  unsavedChoiceId: string | null;
  currentCumulativeMs: number;
  lastSavedDraftCumulativeMs: number;
  saveExamDraftAnswerFn: (
    input: unknown,
  ) => Promise<ActionResult<SaveExamDraftAnswerOutput>>;
  isExamExpiring?: (() => boolean) | undefined;
  isMounted?: () => boolean;
  setLoadState: (state: AsyncLoadStateWithIdle) => void;
  onSaved?: (draft: {
    questionId: string;
    selectedChoiceId: string | null;
    cumulativeMs: number;
  }) => void;
  onExamEnded?: (() => void) | undefined;
  onStateChangedConcurrently?: () => void;
}): Promise<ExamDraftSaveResult> {
  if (!input.question) return { ok: true };
  if (input.question.session?.mode !== 'exam') return { ok: true };

  const hasCumulativeTimeAdvanced =
    input.currentCumulativeMs > input.lastSavedDraftCumulativeMs;

  if (input.unsavedChoiceId === null && !hasCumulativeTimeAdvanced) {
    return { ok: true };
  }

  let res: ActionResult<SaveExamDraftAnswerOutput>;
  try {
    res = await withTimeout(
      input.saveExamDraftAnswerFn({
        sessionId: input.sessionId,
        questionId: input.question.questionId,
        selectedChoiceId: input.unsavedChoiceId,
        cumulativeMs: input.currentCumulativeMs,
      }),
      SAVE_DRAFT_TIMEOUT_MS,
    );
  } catch (error) {
    if (input.isMounted?.() === false || input.isExamExpiring?.())
      return { ok: false, code: null };
    input.setLoadState({
      status: 'error',
      message: getThrownErrorMessage(error),
    });
    return { ok: false, code: null };
  }

  // A late save must not navigate or start finalization in a different session.
  if (input.isMounted?.() === false || blockedByExpiry(input, res))
    return { ok: false, code: null };
  if (!res.ok) {
    const reason = getActionResultConflictReason(res);
    if (
      reason === PracticeSessionConflictReasons.AlreadyEnded &&
      input.onExamEnded
    ) {
      input.onExamEnded();
    } else if (
      reason === PracticeSessionConflictReasons.StateChangedConcurrently
    ) {
      input.onStateChangedConcurrently?.();
    } else {
      input.setLoadState({
        status: 'error',
        message: getActionResultErrorMessage(res),
      });
    }
    return {
      ok: false,
      code: res.error.code,
      ...(reason !== undefined ? { reason } : {}),
    };
  }

  input.onSaved?.({
    questionId: input.question.questionId,
    selectedChoiceId: res.data.draftSelectedChoiceId,
    cumulativeMs: res.data.draftCumulativeMs,
  });

  // Another tab or device saved this question after more time, so the server
  // kept its draft. Say so instead of moving on as if this choice were saved.
  if (
    input.unsavedChoiceId !== null &&
    res.data.draftSelectedChoiceId !== input.unsavedChoiceId
  ) {
    input.onStateChangedConcurrently?.();
    return {
      ok: false,
      code: 'CONFLICT',
      reason: PracticeSessionConflictReasons.StateChangedConcurrently,
    };
  }

  return { ok: true };
}

export async function runSubmitAnswerFlow<
  TQuestion extends { questionId: string },
>(input: {
  question: TQuestion | null;
  selectedChoiceId: string | null;
  questionLoadedAtMs: number | null;
  submitIdempotencyKey: string | null;
  submitAnswerFn: (input: unknown) => Promise<ActionResult<SubmitAnswerOutput>>;
  buildSubmitInput: (input: {
    question: TQuestion;
    selectedChoiceId: string;
    idempotencyKey: string | null;
    timeSpentSeconds: number;
  }) => unknown;
  nowMs: () => number;
  setLoadState: (state: AsyncLoadStateWithIdle) => void;
  setSubmitResult: (
    result: SubmitAnswerOutput | null,
    questionId?: string | null,
  ) => void;
  onSuccess?: ((result: SubmitAnswerOutput) => void) | undefined;
  recoverSession?: SessionRecovery | undefined;
  /**
   * Reloads the item after a not-found answer, resolving true when that
   * explains the failure, e.g. the question was withdrawn (ADR-021 §3).
   */
  recoverQuestionNotFound?: (() => Promise<boolean>) | undefined;
  rotateIdempotencyKey?: (() => void) | undefined;
  createRequestSequenceId: () => number;
  isLatestRequest: (requestId: number) => boolean;
  isMounted?: (() => boolean) | undefined;
}): Promise<void> {
  assertRequestSequencingHooks(input);
  if (!input.question) return;
  if (!input.selectedChoiceId) return;

  const isMounted = input.isMounted ?? (() => true);
  const requestId = input.createRequestSequenceId();
  const canCommit = () => {
    if (!isMounted()) return false;
    return input.isLatestRequest(requestId);
  };

  const timeSpentSeconds = buildTimeSpentSeconds(
    input.questionLoadedAtMs,
    input.nowMs(),
  );

  let res: ActionResult<SubmitAnswerOutput>;
  try {
    res = await withTimeout(
      input.submitAnswerFn(
        input.buildSubmitInput({
          question: input.question,
          selectedChoiceId: input.selectedChoiceId,
          idempotencyKey: input.submitIdempotencyKey,
          timeSpentSeconds,
        }),
      ),
      SUBMIT_ANSWER_TIMEOUT_MS,
    );
  } catch (error) {
    if (!canCommit()) return;

    input.setLoadState({
      status: 'error',
      message: getThrownErrorMessage(error),
    });
    return;
  }
  if (!canCommit()) return;

  if (!res.ok) {
    rotateIdempotencyKeyAfterDeterminateError(
      IdempotentActionNames.SubmitAnswer,
      res.error,
      input.rotateIdempotencyKey,
    );
    const recovery = await tryRecoverEndedSessionConflict({
      result: res,
      recoverSession: input.recoverSession,
      canCommit,
    });
    if (recovery === 'stale-request' || recovery === 'handled') return;
    if (res.error.code === 'NOT_FOUND' && input.recoverQuestionNotFound) {
      const recovered = await input.recoverQuestionNotFound();
      if (!canCommit() || recovered) return;
    }

    input.setLoadState({
      status: 'error',
      message: getActionResultErrorMessage(res),
    });
    return;
  }

  input.setSubmitResult(res.data, input.question.questionId);
  input.onSuccess?.(res.data);
  input.setLoadState({ status: 'ready' });
}
