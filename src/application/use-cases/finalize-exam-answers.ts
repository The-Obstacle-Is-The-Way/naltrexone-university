import {
  ApplicationError,
  AttemptConflictMessages,
  isApplicationError,
  PracticeSessionConflictReasons,
  practiceSessionAlreadyEndedError,
} from '@/src/application/errors';
import type { Logger } from '@/src/application/ports/logger';
import type {
  AttemptWriter,
  PracticeSessionRepository,
  QuestionRepository,
} from '@/src/application/ports/repositories';
import { fetchSessionOwnedQuestionsById } from '@/src/application/shared/fetch-session-owned-questions-by-id';
import type { PracticeSession } from '@/src/domain/entities';
import {
  computeExamDeadline,
  EXAM_FINAL_DRAFT_FLUSH_GRACE_MS,
  gradeAnswer,
  isExamExpired,
  MS_PER_SECOND,
} from '@/src/domain/services';
import { answeredOutcome, omittedOutcome } from '@/src/domain/value-objects';
import {
  type PracticeSessionSummary,
  summarizePracticeSession,
} from './practice-session-summary';
import { SAVE_EXAM_DRAFT_MAX_CUMULATIVE_MS } from './save-exam-draft-answer';

/**
 * BUG-254 grace window for the single-question expiry flush.
 *
 * The ordinary `SaveExamDraftAnswerUseCase` rejects any draft save at/after the
 * deadline. A selection made just before zero can therefore lose its save to the
 * network/event-loop hop and arrive after the deadline. This flush is accepted
 * only from the deadline up to this short window after it.
 *
 * The window is sized to one client mutation round-trip (the doomed draft save's
 * timeout is `STANDARD_MUTATION_TIMEOUT_MS` = 15s) plus the 1s exam-timer tick:
 * it must be at least that long so a genuinely slow network at expiry does not
 * push the follow-up finalize past the window and drop a real answer (the very
 * bug this fixes). It is deliberately kept this tight — not minutes — so the
 * post-deadline window cannot be used to deliberately answer a fresh question
 * (CodeRabbit PR #476 hardening: there is no server "active question" cursor in
 * free-navigation exam mode, so the tight window is the integrity bound).
 */
export const FINALIZE_FLUSH_DEADLINE_GRACE_MS = EXAM_FINAL_DRAFT_FLUSH_GRACE_MS;

export type FinalizeExamFinalDraftAnswer = {
  questionId: string;
  selectedChoiceId: string | null;
  cumulativeMs: number;
};

export type FinalizeExamAnswersInput = {
  userId: string;
  sessionId: string;
  finalDraftAnswer?: FinalizeExamFinalDraftAnswer;
  onlyIfExpired?: boolean;
};

export type FinalizeExamAnswersOutput = PracticeSessionSummary;

type FinalDraftAnswerApplication = {
  session: PracticeSession;
  applied: boolean;
};

export type FinalizeExamAnswersWriteTransaction = <T>(
  fn: (tx: {
    questions: QuestionRepository;
    attempts: AttemptWriter;
    sessions: PracticeSessionRepository;
  }) => Promise<T>,
) => Promise<T>;

const noopFinalizeLogger: Pick<Logger, 'warn'> = {
  warn: () => undefined,
};

function isAttemptAlreadyAnsweredConflict(error: unknown): boolean {
  return (
    isApplicationError(error) &&
    error.code === 'CONFLICT' &&
    error.message === AttemptConflictMessages.AlreadyAnsweredInSession
  );
}

export function computeFinalExamEndedAt(input: {
  now: Date;
  deadline: Date | null;
  /** The latest answer time in epoch ms, or -Infinity when there is none. */
  latestAnsweredAtMs: number;
}): Date {
  const { now, deadline, latestAnsweredAtMs } = input;
  if (deadline === null) {
    return now;
  }

  return new Date(
    Math.min(now.getTime(), Math.max(deadline.getTime(), latestAnsweredAtMs)),
  );
}

function clampDraftCumulativeMs(cumulativeMs: number): number {
  if (!Number.isFinite(cumulativeMs)) return 0;
  return Math.min(SAVE_EXAM_DRAFT_MAX_CUMULATIVE_MS, Math.max(0, cumulativeMs));
}

export class FinalizeExamAnswersUseCase {
  constructor(
    private readonly questions: QuestionRepository,
    private readonly attempts: AttemptWriter,
    private readonly sessions: PracticeSessionRepository,
    private readonly writeTransaction: FinalizeExamAnswersWriteTransaction,
    private readonly now: () => Date = () => new Date(),
    private readonly logger: Pick<Logger, 'warn'> = noopFinalizeLogger,
  ) {}

  async execute(
    input: FinalizeExamAnswersInput,
  ): Promise<FinalizeExamAnswersOutput> {
    const finalizationNow = this.now();

    // The session is read and checked inside the transaction, so the checks
    // hold for the writes they guard.
    return this.writeTransaction(async (tx) => {
      const loadedSession = await tx.sessions.findByIdAndUserId(
        input.sessionId,
        input.userId,
      );
      if (!loadedSession) {
        throw new ApplicationError('NOT_FOUND', 'Practice session not found');
      }

      if (loadedSession.mode !== 'exam') {
        throw new ApplicationError(
          'VALIDATION_ERROR',
          'Finalize exam is only available in exam mode',
        );
      }

      if (loadedSession.endedAt) {
        return this.answerForEndedExam(
          input,
          tx.questions,
          loadedSession,
          loadedSession.endedAt,
        );
      }

      if (
        (input.onlyIfExpired || input.finalDraftAnswer) &&
        !isExamExpired(loadedSession, finalizationNow)
      ) {
        throw new ApplicationError(
          'CONFLICT',
          'Exam time has not expired',
          undefined,
          {
            details: { reason: PracticeSessionConflictReasons.ExamNotExpired },
          },
        );
      }

      // BUG-254: apply the single-question expiry flush BEFORE grading so the
      // selection visible on-screen at expiry is graded instead of omitted.
      // Grading below stays server-authoritative; this only persists the
      // validated candidate draft inside the same finalize transaction.
      const finalDraftApplication = input.finalDraftAnswer
        ? await this.applyFinalDraftAnswer(
            tx,
            loadedSession,
            input.finalDraftAnswer,
            finalizationNow,
          )
        : { session: loadedSession, applied: false };
      const activeSession = finalDraftApplication.session;
      const deadline = computeExamDeadline(activeSession);
      // A final draft is applied only at or after the deadline, within its
      // grace window (applyFinalDraftAnswer).
      const finalAttemptAnsweredAt = finalDraftApplication.applied
        ? finalizationNow
        : computeFinalExamEndedAt({
            now: finalizationNow,
            deadline,
            latestAnsweredAtMs: Number.NEGATIVE_INFINITY,
          });
      // The latest answer time across the session, as epoch milliseconds.
      let latestAnsweredAtMs = Number.NEGATIVE_INFINITY;
      const trackAnsweredAt = (answeredAt: Date | null) => {
        if (answeredAt) {
          latestAnsweredAtMs = Math.max(
            latestAnsweredAtMs,
            answeredAt.getTime(),
          );
        }
      };

      const draftedStates = activeSession.questionStates.filter(
        (state) => state.draftSelectedChoiceId !== null,
      );
      const questionsById = await fetchSessionOwnedQuestionsById(
        tx.questions,
        draftedStates,
      );

      for (const state of activeSession.questionStates) {
        trackAnsweredAt(state.latestAnsweredAt);

        const timeSpentSeconds = Math.floor(
          clampDraftCumulativeMs(state.draftCumulativeMs) / MS_PER_SECOND,
        );
        const selectedChoiceId = state.draftSelectedChoiceId;
        if (selectedChoiceId === null) {
          if (state.latestSelectedChoiceId !== null) continue;

          const outcome = omittedOutcome();
          const attempt = await tx.attempts.insert({
            userId: input.userId,
            questionId: state.questionId,
            questionRevisionId: state.questionRevisionId,
            practiceSessionId: activeSession.id,
            outcome,
            isCorrect: false,
            timeSpentSeconds,
            answeredAt: finalAttemptAnsweredAt,
          });
          trackAnsweredAt(attempt.answeredAt);

          await tx.sessions.finalizeDraftAnswer({
            sessionId: input.sessionId,
            userId: input.userId,
            questionId: state.questionId,
            outcome,
            isCorrect: false,
            answeredAt: attempt.answeredAt,
          });
          continue;
        }

        const question = questionsById.get(state.questionId);
        if (!question) {
          throw new ApplicationError('NOT_FOUND', 'Question not found');
        }

        const grade = gradeAnswer(question, selectedChoiceId);
        const outcome = answeredOutcome(selectedChoiceId);
        const attempt = await tx.attempts.insert({
          userId: input.userId,
          questionId: state.questionId,
          questionRevisionId: question.revisionId,
          practiceSessionId: activeSession.id,
          outcome,
          isCorrect: grade.isCorrect,
          timeSpentSeconds,
          answeredAt: finalAttemptAnsweredAt,
        });
        trackAnsweredAt(attempt.answeredAt);

        await tx.sessions.finalizeDraftAnswer({
          sessionId: input.sessionId,
          userId: input.userId,
          questionId: state.questionId,
          outcome,
          isCorrect: grade.isCorrect,
          answeredAt: attempt.answeredAt,
        });
      }

      const effectiveEndedAt = computeFinalExamEndedAt({
        now: finalizationNow,
        deadline,
        latestAnsweredAtMs,
      });
      const endedSession = await tx.sessions.end(
        input.sessionId,
        input.userId,
        effectiveEndedAt,
      );
      const endedAt = endedSession.endedAt;
      if (!endedAt) {
        throw new ApplicationError(
          'INTERNAL_ERROR',
          'Practice session did not end',
        );
      }

      // Scored in the transaction that records each item's fair chance, so
      // a failed read rolls the finalization back rather than failing after
      // it commits.
      return summarizePracticeSession(tx.questions, endedSession, endedAt);
    }).catch((error: unknown) =>
      this.answerForDoubleFinalizeLoser(input, error),
    );
  }

  private async answerForDoubleFinalizeLoser(
    input: FinalizeExamAnswersInput,
    error: unknown,
  ): Promise<FinalizeExamAnswersOutput> {
    if (!isAttemptAlreadyAnsweredConflict(error)) throw error;

    const freshSession = await this.sessions.findByIdAndUserId(
      input.sessionId,
      input.userId,
    );
    if (!freshSession?.endedAt) throw error;

    return this.answerForEndedExam(
      input,
      this.questions,
      freshSession,
      freshSession.endedAt,
      error,
    );
  }

  /**
   * The exam page submits with `onlyIfExpired` at zero and then needs the
   * results, whoever ended the exam. It gets them here, because asking for them
   * separately can wait behind another of its requests (BUG-412).
   */
  private async answerForEndedExam(
    input: FinalizeExamAnswersInput,
    questions: QuestionRepository,
    session: PracticeSession,
    endedAt: Date,
    cause?: unknown,
  ): Promise<FinalizeExamAnswersOutput> {
    if (!input.onlyIfExpired) throw practiceSessionAlreadyEndedError({ cause });
    return summarizePracticeSession(questions, session, endedAt);
  }

  private async applyFinalDraftAnswer(
    tx: {
      questions: QuestionRepository;
      sessions: PracticeSessionRepository;
    },
    session: PracticeSession,
    finalDraftAnswer: FinalizeExamFinalDraftAnswer,
    now: Date,
  ): Promise<FinalDraftAnswerApplication> {
    const questionState = session.questionStates.find(
      (state) => state.questionId === finalDraftAnswer.questionId,
    );
    if (!questionState) {
      throw new ApplicationError(
        'NOT_FOUND',
        'Question is not part of this practice session',
      );
    }

    const deadline = computeExamDeadline(session);
    const nowMs = now.getTime();
    const isAfterGraceWindow =
      // Stryker disable next-line ConditionalExpression: only an exam reaches here, and an exam always has a deadline
      deadline !== null &&
      nowMs > deadline.getTime() + FINALIZE_FLUSH_DEADLINE_GRACE_MS;
    if (isAfterGraceWindow) {
      this.logger.warn(
        {
          sessionId: session.id,
          questionId: finalDraftAnswer.questionId,
        },
        'Dropped stale final exam draft flush after grace window',
      );
      return { session, applied: false };
    }

    if (finalDraftAnswer.selectedChoiceId !== null) {
      const question = await tx.questions.findByIdForSession(questionState);
      if (!question) {
        throw new ApplicationError('NOT_FOUND', 'Question not found');
      }
      const choiceBelongsToQuestion = question.choices.some(
        (choice) => choice.id === finalDraftAnswer.selectedChoiceId,
      );
      if (!choiceBelongsToQuestion) {
        throw new ApplicationError(
          'VALIDATION_ERROR',
          'Selected choice does not belong to the question',
        );
      }
    }

    const clampedCumulativeMs = clampDraftCumulativeMs(
      finalDraftAnswer.cumulativeMs,
    );
    // saveDraftAnswer keeps draft state monotonic in cumulativeMs and drops a
    // write whose value is below the persisted draft. Floor the flush at the
    // existing (already-capped) draft time so a selection made at expiry is
    // never silently dropped, while preserving the BUG-238 upper bound.
    const persistedCumulativeMs = clampDraftCumulativeMs(
      questionState.draftCumulativeMs,
    );
    const cumulativeMs = Math.max(clampedCumulativeMs, persistedCumulativeMs);

    await tx.sessions.saveDraftAnswer({
      sessionId: session.id,
      userId: session.userId,
      questionId: finalDraftAnswer.questionId,
      selectedChoiceId: finalDraftAnswer.selectedChoiceId,
      cumulativeMs,
    });

    const refreshedSession = await tx.sessions.findByIdAndUserId(
      session.id,
      session.userId,
    );
    if (!refreshedSession) {
      throw new ApplicationError('NOT_FOUND', 'Practice session not found');
    }
    return { session: refreshedSession, applied: true };
  }
}
