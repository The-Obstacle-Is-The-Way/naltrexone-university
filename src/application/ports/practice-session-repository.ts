import type {
  PracticeSession,
  PracticeSessionQuestionState,
} from '@/src/domain/entities';
import type { AnswerOutcome, PracticeMode } from '@/src/domain/value-objects';

export type CompletedPracticeSessionPage = {
  rows: readonly PracticeSession[];
  total: number;
};

export type CompletedPracticeSessionHistorySummary = {
  sessionId: string;
  mode: PracticeMode;
  questionCount: number;
  firstQuestionSlug: string | null;
  answered: number;
  /**
   * The items that count toward the session's score: the learner had a fair
   * chance at them, recorded when the session ended, and their content is not
   * in doubt when this is read (ADR-022 Decision 3, as amended by DEBT-494).
   */
  scored: number;
  /** The scored items answered correctly. */
  scoredCorrect: number;
  startedAt: Date;
  endedAt: Date;
};

export type CompletedPracticeSessionHistorySummaryPage = {
  rows: readonly CompletedPracticeSessionHistorySummary[];
  total: number;
};

export interface PracticeSessionRepository {
  findByIdAndUserId(
    id: string,
    userId: string,
  ): Promise<PracticeSession | null>;
  findLatestIncompleteByUserId(userId: string): Promise<PracticeSession | null>;
  findCompletedByUserId(
    userId: string,
    limit: number,
    offset: number,
    mode?: PracticeMode | null,
  ): Promise<CompletedPracticeSessionPage>;
  findCompletedHistorySummariesByUserId(
    userId: string,
    limit: number,
    offset: number,
    mode?: PracticeMode | null,
  ): Promise<CompletedPracticeSessionHistorySummaryPage>;
  create(input: {
    userId: string;
    mode: 'tutor' | 'exam';
    paramsJson: unknown; // adapter validates + persists exact shape
  }): Promise<PracticeSession>;
  /**
   * Saves an exam draft and returns the one kept. The question may also be open
   * in another tab or on another device, so a save with less time than the kept
   * draft changes nothing, and one without a choice keeps the saved choice: an
   * exam choice cannot be cleared, so none was made there.
   */
  saveDraftAnswer(input: {
    sessionId: string;
    userId: string;
    questionId: string;
    selectedChoiceId: string | null;
    cumulativeMs: number;
  }): Promise<PracticeSessionQuestionState>;
  finalizeDraftAnswer(input: {
    sessionId: string;
    userId: string;
    questionId: string;
    outcome: AnswerOutcome;
    isCorrect: boolean;
    answeredAt: Date;
  }): Promise<PracticeSessionQuestionState>;
  recordQuestionAnswer(input: {
    sessionId: string;
    userId: string;
    questionId: string;
    selectedChoiceId: string;
    isCorrect: boolean;
    answeredAt: Date;
  }): Promise<PracticeSessionQuestionState>;
  setQuestionMarkedForReview(input: {
    sessionId: string;
    userId: string;
    questionId: string;
    markedForReview: boolean;
  }): Promise<PracticeSessionQuestionState>;
  discard(id: string, userId: string): Promise<void>;
  end(id: string, userId: string, endedAt?: Date): Promise<PracticeSession>;
}
