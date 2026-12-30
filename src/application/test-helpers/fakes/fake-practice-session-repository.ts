import {
  ApplicationConflictReasons,
  ApplicationError,
  PracticeSessionConflictMessages,
  practiceSessionAlreadyEndedError,
  practiceSessionStateChangedConcurrentlyError,
} from '@/src/application/errors';
import type { PracticeSessionRepository } from '@/src/application/ports/repositories';
import type { PracticeSession } from '@/src/domain/entities';
import {
  computeSessionScore,
  computeSessionStats,
  countsTowardScore,
  hadFairChanceAtEnd,
} from '@/src/domain/services';
import { defaultRevisionIdOf } from '@/src/domain/test-helpers';
import type {
  AnswerOutcome,
  PracticeMode,
  QuestionAvailability,
  QuestionDifficulty,
} from '@/src/domain/value-objects';
import { selectedChoiceIdOrNull } from '@/src/domain/value-objects';

export const STATE_CHANGED_CONCURRENTLY_MESSAGE =
  PracticeSessionConflictMessages.StateChangedConcurrently;

export class FakePracticeSessionRepository
  implements PracticeSessionRepository
{
  private sessions: readonly PracticeSession[];
  readonly createInputs: Array<{
    userId: string;
    mode: 'tutor' | 'exam';
    paramsJson: unknown;
  }> = [];

  constructor(
    seed: readonly PracticeSession[] = [],
    private readonly options: {
      publishedQuestionSlugsById?: ReadonlyMap<string, string>;
      /**
       * Each question's state now; a question not listed is available. A
       * session ending now records an item's fair chance from it, and a
       * history score leaves out an item whose content is in doubt
       * (ADR-022 Amendment). A test may change the map between the two.
       */
      availabilityByQuestionId?: ReadonlyMap<string, QuestionAvailability>;
      /**
       * Questions whose current answer key differs from the revision their
       * items are bound to (ADR-022 Decision 4): an answered item on one is
       * left out of its history score.
       */
      answerKeyChangedQuestionIds?: ReadonlySet<string>;
    } = {},
  ) {
    this.sessions = seed.map((session) =>
      this.withNormalizedQuestionStates(session),
    );
  }

  private availabilityOf(questionId: string): QuestionAvailability {
    return (
      this.options.availabilityByQuestionId?.get(questionId) ?? 'available'
    );
  }

  private normalizeQuestionState(
    state: Pick<
      PracticeSession['questionStates'][number],
      | 'questionId'
      | 'markedForReview'
      | 'latestSelectedChoiceId'
      | 'latestIsCorrect'
      | 'latestAnsweredAt'
    > &
      Partial<
        Pick<
          PracticeSession['questionStates'][number],
          | 'questionRevisionId'
          | 'draftSelectedChoiceId'
          | 'draftSavedAt'
          | 'draftCumulativeMs'
          | 'fairChanceAtEnd'
        >
      >,
  ): PracticeSession['questionStates'][number] {
    return {
      questionId: state.questionId,
      // ADR-021: a created item binds its question's revision; the fake,
      // holding no questions, uses the fixtures' default revision.
      questionRevisionId:
        state.questionRevisionId ?? defaultRevisionIdOf(state.questionId),
      markedForReview: state.markedForReview,
      latestSelectedChoiceId: state.latestSelectedChoiceId,
      latestIsCorrect: state.latestIsCorrect,
      latestAnsweredAt: state.latestAnsweredAt,
      draftSelectedChoiceId: state.draftSelectedChoiceId ?? null,
      draftSavedAt: state.draftSavedAt ?? null,
      draftCumulativeMs: state.draftCumulativeMs ?? 0,
      fairChanceAtEnd: state.fairChanceAtEnd ?? null,
    };
  }

  private withNormalizedQuestionStates(
    session: PracticeSession,
  ): PracticeSession {
    const existingByQuestionId = new Map(
      session.questionStates.map((state) => [state.questionId, state]),
    );
    return {
      ...session,
      questionStates: session.questionIds.map((questionId) => {
        const existing = existingByQuestionId.get(questionId);
        if (existing) return this.normalizeQuestionState(existing);
        return this.normalizeQuestionState({
          questionId,
          markedForReview: false,
          latestSelectedChoiceId: null,
          latestIsCorrect: null,
          latestAnsweredAt: null,
        });
      }),
    };
  }

  private updateSession(
    id: string,
    mapFn: (session: PracticeSession) => PracticeSession,
  ): void {
    this.sessions = this.sessions.map((session) =>
      session.id === id ? mapFn(session) : session,
    );
  }

  private async getActiveSession(
    sessionId: string,
    userId: string,
  ): Promise<PracticeSession> {
    const session = await this.findByIdAndUserId(sessionId, userId);
    if (!session) {
      throw new ApplicationError('NOT_FOUND', 'Practice session not found');
    }
    if (session.endedAt) {
      throw practiceSessionAlreadyEndedError();
    }
    return session;
  }

  private requireQuestionState(
    session: PracticeSession,
    questionId: string,
  ): PracticeSession['questionStates'][number] {
    const state = session.questionStates.find(
      (s) => s.questionId === questionId,
    );
    if (!state) {
      throw new ApplicationError(
        'NOT_FOUND',
        'Question is not part of this practice session',
      );
    }
    return state;
  }

  async findByIdAndUserId(
    id: string,
    userId: string,
  ): Promise<PracticeSession | null> {
    const found = this.sessions.find((s) => s.id === id && s.userId === userId);
    if (!found) return null;
    return this.withNormalizedQuestionStates(found);
  }

  async findLatestIncompleteByUserId(
    userId: string,
  ): Promise<PracticeSession | null> {
    const incomplete = this.sessions
      .filter((s) => s.userId === userId && s.endedAt === null)
      .slice()
      .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());

    return incomplete[0] ?? null;
  }

  async findCompletedByUserId(
    userId: string,
    limit: number,
    offset: number,
    mode?: PracticeMode | null,
  ): Promise<{ rows: readonly PracticeSession[]; total: number }> {
    const normalizedLimit = Number.isFinite(limit) ? Math.floor(limit) : 0;
    const normalizedOffset = Number.isFinite(offset) ? Math.floor(offset) : 0;
    const safeLimit = Math.max(0, normalizedLimit);
    const safeOffset = Math.max(0, normalizedOffset);

    const completed = this.sessions
      .filter((s) => s.userId === userId && s.endedAt !== null)
      .filter((s) => (mode ? s.mode === mode : true))
      .slice()
      .sort((a, b) => {
        const endedDelta =
          (b.endedAt?.getTime() ?? 0) - (a.endedAt?.getTime() ?? 0);
        if (endedDelta !== 0) return endedDelta;
        return b.startedAt.getTime() - a.startedAt.getTime();
      });

    return {
      rows:
        safeLimit === 0
          ? []
          : completed.slice(safeOffset, safeOffset + safeLimit),
      total: completed.length,
    };
  }

  async findCompletedHistorySummariesByUserId(
    userId: string,
    limit: number,
    offset: number,
    mode?: PracticeMode | null,
  ) {
    const page = await this.findCompletedByUserId(userId, limit, offset, mode);

    return {
      rows: page.rows.flatMap((session) => {
        if (session.endedAt === null) return [];
        const { answered } = computeSessionStats(session.questionStates);
        const { scored, correct: scoredCorrect } = computeSessionScore(
          session.questionStates,
          (state) =>
            countsTowardScore({
              fairChanceAtEnd: state.fairChanceAtEnd,
              availability: this.availabilityOf(state.questionId),
              keyCorrected:
                state.latestSelectedChoiceId !== null &&
                (this.options.answerKeyChangedQuestionIds?.has(
                  state.questionId,
                ) ??
                  false),
            }),
        );
        return [
          {
            sessionId: session.id,
            mode: session.mode,
            questionCount: session.questionIds.length,
            firstQuestionSlug:
              this.options.publishedQuestionSlugsById?.get(
                session.questionIds[0] ?? '',
              ) ?? null,
            answered,
            scored,
            scoredCorrect,
            startedAt: session.startedAt,
            endedAt: session.endedAt,
          },
        ];
      }),
      total: page.total,
    };
  }

  async create(input: {
    userId: string;
    mode: 'tutor' | 'exam';
    paramsJson: unknown;
  }): Promise<PracticeSession> {
    if (
      this.sessions.some(
        (session) =>
          session.userId === input.userId && session.endedAt === null,
      )
    ) {
      throw new ApplicationError(
        'CONFLICT',
        'You already have an incomplete practice session. Resume or abandon it before starting a new one.',
        undefined,
        {
          details: {
            reason: ApplicationConflictReasons.IncompleteSessionExists,
          },
        },
      );
    }

    this.createInputs.push(input);
    const params = input.paramsJson as {
      questionIds: string[];
      tagSlugs: string[];
      difficulties: QuestionDifficulty[];
    };
    const session: PracticeSession = {
      id: crypto.randomUUID(),
      userId: input.userId,
      mode: input.mode,
      questionIds: params.questionIds,
      questionStates: params.questionIds.map((questionId) =>
        this.normalizeQuestionState({
          questionId,
          markedForReview: false,
          latestSelectedChoiceId: null,
          latestIsCorrect: null,
          latestAnsweredAt: null,
        }),
      ),
      tagFilters: params.tagSlugs,
      difficultyFilters: params.difficulties,
      startedAt: new Date(),
      endedAt: null,
    };

    this.sessions = [...this.sessions, session];
    return session;
  }

  async saveDraftAnswer(input: {
    sessionId: string;
    userId: string;
    questionId: string;
    selectedChoiceId: string | null;
    cumulativeMs: number;
  }): Promise<PracticeSession['questionStates'][number]> {
    const session = await this.getActiveSession(input.sessionId, input.userId);
    this.requireQuestionState(session, input.questionId);

    const savedAt = new Date();
    let updatedState: PracticeSession['questionStates'][number] | null = null;
    this.updateSession(input.sessionId, (existing) => {
      const next = this.withNormalizedQuestionStates(existing);
      const questionStates = next.questionStates.map((state) => {
        if (state.questionId !== input.questionId) return state;

        if (
          (state.draftSavedAt && state.draftSavedAt > savedAt) ||
          input.cumulativeMs < state.draftCumulativeMs
        ) {
          updatedState = state;
          return state;
        }

        updatedState = {
          ...state,
          draftSelectedChoiceId:
            input.selectedChoiceId ?? state.draftSelectedChoiceId,
          draftSavedAt: savedAt,
          draftCumulativeMs: input.cumulativeMs,
        };
        return updatedState;
      });
      return { ...next, questionStates };
    });

    if (!updatedState) {
      throw practiceSessionStateChangedConcurrentlyError();
    }
    return updatedState;
  }

  async finalizeDraftAnswer(input: {
    sessionId: string;
    userId: string;
    questionId: string;
    outcome: AnswerOutcome;
    isCorrect: boolean;
    answeredAt: Date;
  }): Promise<PracticeSession['questionStates'][number]> {
    const session = await this.getActiveSession(input.sessionId, input.userId);
    this.requireQuestionState(session, input.questionId);

    let updatedState: PracticeSession['questionStates'][number] | null = null;
    this.updateSession(input.sessionId, (existing) => {
      const next = this.withNormalizedQuestionStates(existing);
      const questionStates = next.questionStates.map((state) => {
        if (state.questionId !== input.questionId) return state;
        updatedState = {
          ...state,
          latestSelectedChoiceId: selectedChoiceIdOrNull(input.outcome),
          latestIsCorrect: input.isCorrect,
          latestAnsweredAt: input.answeredAt,
          draftSelectedChoiceId: null,
          draftSavedAt: null,
          draftCumulativeMs: 0,
        };
        return updatedState;
      });
      return { ...next, questionStates };
    });

    if (!updatedState) {
      throw practiceSessionStateChangedConcurrentlyError();
    }
    return updatedState;
  }

  async recordQuestionAnswer(input: {
    sessionId: string;
    userId: string;
    questionId: string;
    selectedChoiceId: string;
    isCorrect: boolean;
    answeredAt: Date;
  }): Promise<PracticeSession['questionStates'][number]> {
    const session = await this.getActiveSession(input.sessionId, input.userId);
    this.requireQuestionState(session, input.questionId);

    let updatedState: PracticeSession['questionStates'][number] | null = null;
    this.updateSession(input.sessionId, (existing) => {
      const next = this.withNormalizedQuestionStates(existing);
      const questionStates = next.questionStates.map((state) => {
        if (state.questionId !== input.questionId) return state;
        updatedState = {
          ...state,
          latestSelectedChoiceId: input.selectedChoiceId,
          latestIsCorrect: input.isCorrect,
          latestAnsweredAt: input.answeredAt,
        };
        return updatedState;
      });
      return { ...next, questionStates };
    });

    if (!updatedState) {
      throw practiceSessionStateChangedConcurrentlyError();
    }
    return updatedState;
  }

  async setQuestionMarkedForReview(input: {
    sessionId: string;
    userId: string;
    questionId: string;
    markedForReview: boolean;
  }): Promise<PracticeSession['questionStates'][number]> {
    const session = await this.getActiveSession(input.sessionId, input.userId);
    this.requireQuestionState(session, input.questionId);

    let updatedState: PracticeSession['questionStates'][number] | null = null;
    this.updateSession(input.sessionId, (existing) => {
      const next = this.withNormalizedQuestionStates(existing);
      const questionStates = next.questionStates.map((state) => {
        if (state.questionId !== input.questionId) return state;
        updatedState = {
          ...state,
          markedForReview: input.markedForReview,
        };
        return updatedState;
      });
      return { ...next, questionStates };
    });

    if (!updatedState) {
      throw practiceSessionStateChangedConcurrentlyError();
    }
    return updatedState;
  }

  async discard(id: string, userId: string): Promise<void> {
    this.sessions = this.sessions.filter(
      (session) =>
        !(
          session.id === id &&
          session.userId === userId &&
          session.endedAt === null
        ),
    );
  }

  async end(
    id: string,
    userId: string,
    explicitEndedAt?: Date,
  ): Promise<PracticeSession> {
    const existing = await this.findByIdAndUserId(id, userId);
    if (!existing) {
      throw new ApplicationError('NOT_FOUND', 'Practice session not found');
    }

    if (existing.endedAt) {
      throw new ApplicationError(
        'CONFLICT',
        PracticeSessionConflictMessages.AlreadyEnded,
      );
    }

    // ADR-022 Amendment (DEBT-494): the statement that ends the session
    // records, for each item, whether the learner had a fair chance at it.
    const ended: PracticeSession = {
      ...existing,
      endedAt: explicitEndedAt ?? new Date(),
      questionStates: existing.questionStates.map((state) => ({
        ...state,
        fairChanceAtEnd: hadFairChanceAtEnd({
          mode: existing.mode,
          answered: state.latestSelectedChoiceId !== null,
          availability: this.availabilityOf(state.questionId),
        }),
      })),
    };
    this.updateSession(id, () => ended);
    return ended;
  }
}
