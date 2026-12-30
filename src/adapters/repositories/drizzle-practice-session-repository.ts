// WHY large-file: this repository centralizes practice-session persistence invariants and transaction helpers so session state transitions stay consistent across use cases.
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  PRACTICE_SESSIONS_USER_INCOMPLETE_UQ,
  practiceSessionQuestionStates,
  practiceSessions,
  questions,
} from '@/db/schema';
import {
  ApplicationConflictReasons,
  ApplicationError,
} from '@/src/application/errors';
import type { Logger } from '@/src/application/ports/logger';
import type { PracticeSessionRepository } from '@/src/application/ports/repositories';
import type {
  PracticeSession,
  PracticeSessionQuestionState,
} from '@/src/domain/entities';
import {
  type AnswerOutcome,
  type PracticeMode,
  selectedChoiceIdOrNull,
} from '@/src/domain/value-objects';
import type { DrizzleDb } from '../shared/database-types';
import {
  getPostgresConstraintName,
  isPostgresUniqueViolation,
} from './postgres-errors';
import {
  type PracticeSessionParamsJson,
  parsePracticeSessionParamsJson,
} from './practice-session-params';
import {
  toDomainQuestionState,
  updatePracticeSessionQuestionState,
} from './practice-session-question-state-updater';
import {
  answeredSessionItemRevisionsSql,
  answerKeyCorrectedSql,
  countsTowardScoreSql,
  keyCorrectedRevisionsOn,
  keyCorrectedRevisionsSql,
} from './shared/score-eligibility-sql';

type PracticeSessionRow = typeof practiceSessions.$inferSelect;
type PracticeSessionQuestionStateRow =
  typeof practiceSessionQuestionStates.$inferSelect;

class CorruptPracticeSessionRowError extends ApplicationError {
  constructor(cause: ApplicationError) {
    super('INTERNAL_ERROR', cause.message, cause.fieldErrors, { cause });
    this.name = 'CorruptPracticeSessionRowError';
  }
}

// Each session item's question, for its score (ADR-022 Amendment).
const itemQuestions = alias(questions, 'item_questions');
const itemCounts = countsTowardScoreSql({
  fairChanceAtEnd: practiceSessionQuestionStates.fairChanceAtEnd,
  question: itemQuestions,
  keyCorrected: answerKeyCorrectedSql(
    sql`${practiceSessionQuestionStates.latestSelectedChoiceId} is not null`,
  ),
});
export class DrizzlePracticeSessionRepository
  implements PracticeSessionRepository
{
  constructor(
    private readonly db: DrizzleDb,
    private readonly now: () => Date = () => new Date(),
    private readonly logger?: Logger,
  ) {}

  private toDomain(
    row: PracticeSessionRow,
    params: PracticeSessionParamsJson,
    questionStateRows: readonly PracticeSessionQuestionStateRow[],
  ): PracticeSession {
    return {
      id: row.id,
      userId: row.userId,
      mode: row.mode,
      questionIds: params.questionIds,
      questionStates: this.toOrderedDomainQuestionStates(
        row.id,
        params,
        questionStateRows,
      ),
      tagFilters: params.tagSlugs,
      difficultyFilters: params.difficulties,
      startedAt: row.startedAt,
      endedAt: row.endedAt ?? null,
    };
  }

  private toOrderedDomainQuestionStates(
    sessionId: string,
    params: PracticeSessionParamsJson,
    rows: readonly PracticeSessionQuestionStateRow[],
  ): PracticeSessionQuestionState[] {
    if (rows.length > params.questionIds.length) {
      this.corruptRow(
        `Practice session ${sessionId} has inconsistent normalized question state`,
      );
    }
    if (rows.length < params.questionIds.length) {
      this.corruptRow(
        `Practice session ${sessionId} is missing normalized question state`,
      );
    }

    const rowsByQuestionId = new Map(rows.map((row) => [row.questionId, row]));
    return params.questionIds.map((questionId, position) => {
      const row = rowsByQuestionId.get(questionId);
      if (!row || row.position !== position) {
        this.corruptRow(
          `Practice session ${sessionId} is missing normalized question state`,
        );
      }
      return toDomainQuestionState(row);
    });
  }

  private assertExactOrderedQuestionIds(input: {
    sessionId: string;
    expectedQuestionIds: readonly string[];
    actualQuestionIds: readonly string[];
    actualPositions: readonly number[];
  }): void {
    if (input.actualQuestionIds.length > input.expectedQuestionIds.length) {
      this.corruptRow(
        `Practice session ${input.sessionId} has inconsistent normalized question state`,
      );
    }
    if (input.actualQuestionIds.length < input.expectedQuestionIds.length) {
      this.corruptRow(
        `Practice session ${input.sessionId} is missing normalized question state`,
      );
    }
    if (
      input.expectedQuestionIds.some(
        (questionId, position) =>
          input.actualQuestionIds[position] !== questionId ||
          input.actualPositions[position] !== position,
      )
    ) {
      this.corruptRow(
        `Practice session ${input.sessionId} is missing normalized question state`,
      );
    }
  }

  private corruptRow(message: string): never {
    throw new CorruptPracticeSessionRowError(
      new ApplicationError('INTERNAL_ERROR', message),
    );
  }

  private async loadQuestionStateRowsBySessionIds(
    db: DrizzleDb,
    sessionIds: readonly string[],
  ): Promise<Map<string, PracticeSessionQuestionStateRow[]>> {
    const rowsBySessionId = new Map<
      string,
      PracticeSessionQuestionStateRow[]
    >();
    if (sessionIds.length === 0) return rowsBySessionId;

    const rows = await db
      .select()
      .from(practiceSessionQuestionStates)
      .where(
        inArray(practiceSessionQuestionStates.practiceSessionId, sessionIds),
      )
      .orderBy(
        asc(practiceSessionQuestionStates.practiceSessionId),
        asc(practiceSessionQuestionStates.position),
      );

    for (const row of rows) {
      const existing = rowsBySessionId.get(row.practiceSessionId);
      if (existing) {
        existing.push(row);
      } else {
        rowsBySessionId.set(row.practiceSessionId, [row]);
      }
    }

    return rowsBySessionId;
  }

  private completedSessionCondition(
    userId: string,
    mode?: PracticeMode | null,
  ) {
    return and(
      eq(practiceSessions.userId, userId),
      isNotNull(practiceSessions.endedAt),
      mode ? eq(practiceSessions.mode, mode) : undefined,
    );
  }

  private async inRepeatableRead<T>(
    action: (db: DrizzleDb) => Promise<T>,
  ): Promise<T> {
    // On a tx-bound this.db, this nests as a SAVEPOINT that inherits the outer
    // snapshot; drizzle ignores this isolation config for the nested call.
    return this.db.transaction((tx) => action(tx as unknown as DrizzleDb), {
      isolationLevel: 'repeatable read',
    });
  }

  private async findRowByIdAndUserId(
    db: DrizzleDb,
    id: string,
    userId: string,
  ): Promise<PracticeSessionRow | null> {
    const row = await db.query.practiceSessions.findFirst({
      where: and(
        eq(practiceSessions.id, id),
        eq(practiceSessions.userId, userId),
      ),
    });

    return row ?? null;
  }

  private parsePersistedParamsJson(value: unknown): PracticeSessionParamsJson {
    try {
      return parsePracticeSessionParamsJson(value, 'INTERNAL_ERROR');
    } catch (error) {
      if (
        error instanceof ApplicationError &&
        error.code === 'INTERNAL_ERROR'
      ) {
        throw new CorruptPracticeSessionRowError(error);
      }
      throw error;
    }
  }

  private async toDomainFromRow(
    db: DrizzleDb,
    row: PracticeSessionRow,
  ): Promise<PracticeSession> {
    const params = this.parsePersistedParamsJson(row.paramsJson);
    const stateRowsBySessionId = await this.loadQuestionStateRowsBySessionIds(
      db,
      [row.id],
    );
    return this.toDomain(row, params, stateRowsBySessionId.get(row.id) ?? []);
  }

  private async toDomainFromListRow(
    db: DrizzleDb,
    row: PracticeSessionRow,
  ): Promise<PracticeSession> {
    return this.toDomainFromRow(db, row);
  }

  private toCompletedDomainFromListRow(input: {
    row: PracticeSessionRow;
    stateRows: readonly PracticeSessionQuestionStateRow[];
  }): PracticeSession {
    const params = this.parsePersistedParamsJson(input.row.paramsJson);
    return this.toDomain(input.row, params, input.stateRows);
  }

  private isCorruptPracticeSessionRowError(
    error: unknown,
  ): error is CorruptPracticeSessionRowError {
    return error instanceof CorruptPracticeSessionRowError;
  }

  private logSkippedCorruptPracticeSessionRow(input: {
    row: PracticeSessionRow;
    msg: string;
    mode?: PracticeMode | null;
    error: unknown;
  }): void {
    this.logger?.warn(
      {
        sessionId: input.row.id,
        mode: input.mode ?? null,
        rowMode: input.row.mode,
        error: input.error,
      },
      input.msg,
    );
  }

  // A question that no longer exists has no current revision; the caller's
  // transaction fails and the creation reports INTERNAL_ERROR, as the foreign
  // key did before bindings were required.
  private currentRevisionOf(
    revisionIdByQuestionId: ReadonlyMap<string, string>,
    questionId: string,
  ): string {
    const revisionId = revisionIdByQuestionId.get(questionId);
    if (!revisionId) {
      throw new Error(`Question ${questionId} has no current revision`);
    }
    return revisionId;
  }

  private initialQuestionStateRows(input: {
    sessionId: string;
    questionIds: readonly string[];
    revisionIdByQuestionId: ReadonlyMap<string, string>;
  }): Array<typeof practiceSessionQuestionStates.$inferInsert> {
    return input.questionIds.map((questionId, position) => ({
      practiceSessionId: input.sessionId,
      questionId,
      // ADR-021: each item binds the revision the learner is shown.
      questionRevisionId: this.currentRevisionOf(
        input.revisionIdByQuestionId,
        questionId,
      ),
      position,
      markedForReview: false,
      latestSelectedChoiceId: null,
      latestIsCorrect: null,
      latestAnsweredAt: null,
      draftSelectedChoiceId: null,
      draftSavedAt: null,
      draftCumulativeMs: 0,
    }));
  }

  async findByIdAndUserId(id: string, userId: string) {
    return this.inRepeatableRead(async (db) => {
      const row = await this.findRowByIdAndUserId(db, id, userId);
      if (!row) return null;
      return this.toDomainFromRow(db, row);
    });
  }

  async findLatestIncompleteByUserId(
    userId: string,
  ): Promise<PracticeSession | null> {
    return this.inRepeatableRead(async (db) => {
      const row = await db.query.practiceSessions.findFirst({
        where: and(
          eq(practiceSessions.userId, userId),
          isNull(practiceSessions.endedAt),
        ),
        orderBy: (table, { desc }) => [desc(table.startedAt)],
      });

      if (!row) return null;

      try {
        return await this.toDomainFromListRow(db, row);
      } catch (error) {
        if (!this.isCorruptPracticeSessionRowError(error)) {
          throw error;
        }
        this.logSkippedCorruptPracticeSessionRow({
          row,
          msg: 'Skipping corrupt incomplete practice session row',
          error,
        });
        return null;
      }
    });
  }

  async findCompletedByUserId(
    userId: string,
    limit: number,
    offset: number,
    mode?: PracticeMode | null,
  ) {
    const safeLimit = Number.isInteger(limit) && limit > 0 ? limit : 0;
    const safeOffset = Number.isInteger(offset) ? Math.max(0, offset) : 0;

    return this.db.transaction(
      async (tx) => {
        const [countRow] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(practiceSessions)
          .where(this.completedSessionCondition(userId, mode));
        const total = countRow?.count ?? 0;

        if (safeLimit === 0 || total === 0) {
          return { rows: [], total };
        }

        const rows = await tx.query.practiceSessions.findMany({
          where: this.completedSessionCondition(userId, mode),
          orderBy: (table, { desc }) => [
            desc(table.endedAt),
            desc(table.startedAt),
          ],
          limit: safeLimit,
          offset: safeOffset,
        });
        const stateRowsBySessionId =
          await this.loadQuestionStateRowsBySessionIds(
            tx as unknown as DrizzleDb,
            rows.map((row) => row.id),
          );

        const domainRows: PracticeSession[] = [];
        for (const row of rows) {
          try {
            domainRows.push(
              this.toCompletedDomainFromListRow({
                row,
                stateRows: stateRowsBySessionId.get(row.id) ?? [],
              }),
            );
          } catch (error) {
            if (!this.isCorruptPracticeSessionRowError(error)) {
              throw error;
            }
            this.logSkippedCorruptPracticeSessionRow({
              row,
              msg: 'Skipping corrupt completed practice session row',
              mode: mode ?? null,
              error,
            });
          }
        }

        return {
          rows: domainRows,
          total,
        };
      },
      { isolationLevel: 'repeatable read' },
    );
  }

  async findCompletedHistorySummariesByUserId(
    userId: string,
    limit: number,
    offset: number,
    mode?: PracticeMode | null,
  ) {
    const safeLimit = Number.isInteger(limit) && limit > 0 ? limit : 0;
    const safeOffset = Number.isInteger(offset) ? Math.max(0, offset) : 0;

    return this.db.transaction(
      async (tx) => {
        const [countRow] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(practiceSessions)
          .where(this.completedSessionCondition(userId, mode));
        const total = countRow?.count ?? 0;

        if (safeLimit === 0 || total === 0) {
          return { rows: [], total };
        }

        const rows = await tx
          .select({
            id: practiceSessions.id,
            userId: practiceSessions.userId,
            mode: practiceSessions.mode,
            paramsJson: practiceSessions.paramsJson,
            startedAt: practiceSessions.startedAt,
            endedAt: practiceSessions.endedAt,
            orderedQuestionIds: sql<string[]>`
              coalesce(
                array_agg(
                  ${practiceSessionQuestionStates.questionId}
                  order by ${practiceSessionQuestionStates.position}
                ) filter (
                  where ${practiceSessionQuestionStates.questionId} is not null
                ),
                array[]::uuid[]
              )
            `,
            orderedPositions: sql<number[]>`
              coalesce(
                array_agg(
                  ${practiceSessionQuestionStates.position}
                  order by ${practiceSessionQuestionStates.position}
                ) filter (
                  where ${practiceSessionQuestionStates.position} is not null
                ),
                array[]::integer[]
              )
            `,
            answered: sql<number>`
              count(${practiceSessionQuestionStates.latestSelectedChoiceId})::int
            `,
            // ADR-022 Amendment (DEBT-494): an item counts when the learner
            // had a fair chance at it, recorded when the session ended, and
            // its question's content is not now in doubt.
            scored: sql<number>`
              count(*) filter (where ${itemCounts})::int
            `,
            scoredCorrect: sql<number>`
              count(*) filter (
                where ${itemCounts}
                  and ${practiceSessionQuestionStates.latestSelectedChoiceId} is not null
                  and ${practiceSessionQuestionStates.latestIsCorrect} is true
              )::int
            `,
            firstQuestionSlug: sql<string | null>`max(${questions.slug})`,
          })
          .from(practiceSessions)
          .leftJoin(
            practiceSessionQuestionStates,
            eq(
              practiceSessionQuestionStates.practiceSessionId,
              practiceSessions.id,
            ),
          )
          .leftJoin(
            questions,
            and(
              eq(questions.id, practiceSessionQuestionStates.questionId),
              eq(practiceSessionQuestionStates.position, 0),
              eq(questions.status, 'published'),
            ),
          )
          .leftJoin(
            itemQuestions,
            eq(itemQuestions.id, practiceSessionQuestionStates.questionId),
          )
          .leftJoin(
            keyCorrectedRevisionsSql(answeredSessionItemRevisionsSql(userId)),
            keyCorrectedRevisionsOn(
              practiceSessionQuestionStates.questionRevisionId,
            ),
          )
          .where(this.completedSessionCondition(userId, mode))
          .groupBy(practiceSessions.id)
          .orderBy(
            desc(practiceSessions.endedAt),
            desc(practiceSessions.startedAt),
          )
          .limit(safeLimit)
          .offset(safeOffset);

        const summaries = [];
        for (const row of rows) {
          try {
            const params = this.parsePersistedParamsJson(row.paramsJson);
            this.assertExactOrderedQuestionIds({
              sessionId: row.id,
              expectedQuestionIds: params.questionIds,
              actualQuestionIds: row.orderedQuestionIds,
              actualPositions: row.orderedPositions,
            });
            if (row.endedAt === null) {
              this.corruptRow(
                `Completed practice session ${row.id} is missing ended_at`,
              );
            }
            summaries.push({
              sessionId: row.id,
              mode: row.mode,
              questionCount: params.questionIds.length,
              firstQuestionSlug: row.firstQuestionSlug,
              answered: row.answered,
              scored: row.scored,
              scoredCorrect: row.scoredCorrect,
              startedAt: row.startedAt,
              endedAt: row.endedAt,
            });
          } catch (error) {
            if (!this.isCorruptPracticeSessionRowError(error)) {
              throw error;
            }
            this.logSkippedCorruptPracticeSessionRow({
              row,
              msg: 'Skipping corrupt completed practice session row',
              mode: mode ?? null,
              error,
            });
          }
        }

        return { rows: summaries, total };
      },
      { isolationLevel: 'repeatable read' },
    );
  }

  async create(input: {
    userId: string;
    mode: 'tutor' | 'exam';
    paramsJson: unknown;
  }) {
    const params = parsePracticeSessionParamsJson(
      input.paramsJson,
      'VALIDATION_ERROR',
    );

    let created:
      | {
          row: PracticeSessionRow;
          stateRows: PracticeSessionQuestionStateRow[];
          params: PracticeSessionParamsJson;
        }
      | undefined;
    try {
      created = await this.db.transaction(async (tx) => {
        const [row] = await tx
          .insert(practiceSessions)
          .values({
            userId: input.userId,
            mode: input.mode,
            paramsJson: params,
          })
          .returning();

        if (!row) return undefined;

        // ADR-021: a shared lock on the question rows serializes this read
        // with a content write, which takes NO KEY UPDATE while it appends
        // a revision and moves the current pointer, so a session binds the
        // pointer as that write committed it. These shared locks do not block
        // each other. ID ordering matches the content writers (BUG-314),
        // preventing cycles across a batch. Two creations for one user can still
        // contend at the incomplete-session unique index (#1208 review).
        const revisions = await tx
          .select({
            questionId: questions.id,
            revisionId: questions.currentRevisionId,
          })
          .from(questions)
          .where(inArray(questions.id, params.questionIds))
          .orderBy(asc(questions.id))
          .for('share');

        const stateRows = await tx
          .insert(practiceSessionQuestionStates)
          .values(
            this.initialQuestionStateRows({
              sessionId: row.id,
              questionIds: params.questionIds,
              revisionIdByQuestionId: new Map(
                revisions.map((revision) => [
                  revision.questionId,
                  revision.revisionId,
                ]),
              ),
            }),
          )
          .returning();

        return { row, stateRows, params };
      });
    } catch (error) {
      if (
        isPostgresUniqueViolation(error) &&
        getPostgresConstraintName(error) ===
          PRACTICE_SESSIONS_USER_INCOMPLETE_UQ
      ) {
        // Carry the same typed reason as the use-case pre-check so the
        // race-loser path also renders the Resume/Abandon recovery and the
        // client rotates its key determinately.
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
      throw new ApplicationError(
        'INTERNAL_ERROR',
        'Failed to create practice session',
        undefined,
        { cause: error },
      );
    }

    if (!created) {
      throw new ApplicationError(
        'INTERNAL_ERROR',
        'Failed to create practice session',
      );
    }

    return this.toDomain(created.row, created.params, created.stateRows);
  }

  async recordQuestionAnswer(input: {
    sessionId: string;
    userId: string;
    questionId: string;
    selectedChoiceId: string;
    isCorrect: boolean;
    answeredAt: Date;
  }): Promise<PracticeSessionQuestionState> {
    return updatePracticeSessionQuestionState({
      db: this.db,
      now: this.now,
      sessionId: input.sessionId,
      userId: input.userId,
      questionId: input.questionId,
      updateFn: (current) => ({
        ...current,
        latestSelectedChoiceId: input.selectedChoiceId,
        latestIsCorrect: input.isCorrect,
        latestAnsweredAt: input.answeredAt,
      }),
    });
  }

  async saveDraftAnswer(input: {
    sessionId: string;
    userId: string;
    questionId: string;
    selectedChoiceId: string | null;
    cumulativeMs: number;
  }): Promise<PracticeSessionQuestionState> {
    const savedAt = this.now();

    return updatePracticeSessionQuestionState({
      db: this.db,
      now: this.now,
      sessionId: input.sessionId,
      userId: input.userId,
      questionId: input.questionId,
      updateFn: (current) => {
        if (
          (current.draftSavedAt && current.draftSavedAt > savedAt) ||
          input.cumulativeMs < current.draftCumulativeMs
        ) {
          return current;
        }

        return {
          ...current,
          draftSelectedChoiceId:
            input.selectedChoiceId ?? current.draftSelectedChoiceId,
          draftSavedAt: savedAt,
          draftCumulativeMs: input.cumulativeMs,
        };
      },
    });
  }

  async finalizeDraftAnswer(input: {
    sessionId: string;
    userId: string;
    questionId: string;
    outcome: AnswerOutcome;
    isCorrect: boolean;
    answeredAt: Date;
  }): Promise<PracticeSessionQuestionState> {
    return updatePracticeSessionQuestionState({
      db: this.db,
      now: this.now,
      sessionId: input.sessionId,
      userId: input.userId,
      questionId: input.questionId,
      updateFn: (current) => ({
        ...current,
        latestSelectedChoiceId: selectedChoiceIdOrNull(input.outcome),
        latestIsCorrect: input.isCorrect,
        latestAnsweredAt: input.answeredAt,
        draftSelectedChoiceId: null,
        draftSavedAt: null,
        draftCumulativeMs: 0,
      }),
    });
  }

  async setQuestionMarkedForReview(input: {
    sessionId: string;
    userId: string;
    questionId: string;
    markedForReview: boolean;
  }): Promise<PracticeSessionQuestionState> {
    return updatePracticeSessionQuestionState({
      db: this.db,
      now: this.now,
      sessionId: input.sessionId,
      userId: input.userId,
      questionId: input.questionId,
      classifyStatementCancellation: true,
      updateFn: (current) => ({
        ...current,
        markedForReview: input.markedForReview,
      }),
    });
  }

  async discard(id: string, userId: string): Promise<void> {
    await this.db.transaction(
      async (tx) => {
        await tx.delete(practiceSessionQuestionStates).where(
          and(
            eq(practiceSessionQuestionStates.practiceSessionId, id),
            sql`exists (
              select 1
              from ${practiceSessions}
              where ${practiceSessions.id} = ${practiceSessionQuestionStates.practiceSessionId}
                and ${practiceSessions.userId} = ${userId}
                and ${practiceSessions.endedAt} is null
            )`,
          ),
        );

        await tx
          .delete(practiceSessions)
          .where(
            and(
              eq(practiceSessions.id, id),
              eq(practiceSessions.userId, userId),
              isNull(practiceSessions.endedAt),
            ),
          );
      },
      { isolationLevel: 'repeatable read' },
    );
  }

  async end(id: string, userId: string, explicitEndedAt?: Date) {
    const existingSession = await this.inRepeatableRead(async (db) => {
      const existingRow = await this.findRowByIdAndUserId(db, id, userId);
      if (!existingRow) {
        throw new ApplicationError('NOT_FOUND', 'Practice session not found');
      }

      if (existingRow.endedAt) {
        throw new ApplicationError(
          'CONFLICT',
          'Practice session already ended',
        );
      }

      return this.toDomainFromRow(db, existingRow);
    });
    const endedAt = explicitEndedAt ?? this.now();
    // ADR-022 Amendment (DEBT-494): the statement that ends the session also
    // records, for each item, whether the learner had a fair chance at it: its
    // question is published now, or a tutor answer already gave it one, as
    // the domain's hadFairChanceAtEnd decides. One statement, so the record
    // and the end commit together in every caller's transaction context.
    // A tutor submit in another tab can commit while this statement runs.
    // The answer then counts, but the session returned below, read before this
    // statement, can omit it, and its answered_at (database clock) can be later
    // than this ended_at (application clock). The owner accepted that residual
    // (DEBT-437). If a strict "no answer after ended_at" rule is ever needed,
    // make end() win the race; do not make every submit lock the session row.
    const ended = await this.db.execute<{
      question_id: string | null;
      fair_chance_at_end: boolean | null;
    }>(sql`
      WITH ended AS (
        UPDATE ${practiceSessions}
        SET ended_at = ${sql.param(endedAt, practiceSessions.endedAt)}
        WHERE id = ${id} AND user_id = ${userId} AND ended_at IS NULL
        RETURNING id, mode
      ), recorded AS (
        UPDATE ${practiceSessionQuestionStates} AS state
        SET fair_chance_at_end =
          question.status = 'published'
          OR (ended.mode = 'tutor' AND state.latest_selected_choice_id IS NOT NULL)
        FROM ended, ${questions} AS question
        WHERE state.practice_session_id = ended.id
          AND question.id = state.question_id
        RETURNING state.question_id, state.fair_chance_at_end
      )
      SELECT recorded.question_id, recorded.fair_chance_at_end
      FROM ended LEFT JOIN recorded ON true
    `);
    const updated = ended.length > 0;

    // Per-context contract: standalone READ COMMITTED can reach this branch
    // after a concurrent committed end, and the fresh top-level re-read below
    // correctly returns CONFLICT. Under a tx-bound REPEATABLE READ caller the
    // guarded UPDATE raises 40001, owned by
    // runPracticeSessionStateWriteTransaction; this 0-row recovery is dead in
    // that context and MUST NOT be relied on because its nested re-read would
    // inherit the stale outer snapshot.
    if (!updated) {
      const current = await this.findByIdAndUserId(id, userId);
      if (!current) {
        throw new ApplicationError('NOT_FOUND', 'Practice session not found');
      }
      if (current.endedAt) {
        throw new ApplicationError(
          'CONFLICT',
          'Practice session already ended',
        );
      }
      throw new ApplicationError(
        'INTERNAL_ERROR',
        'Failed to end practice session',
      );
    }

    const fairChanceByQuestionId = new Map(
      ended.map((row) => [row.question_id, row.fair_chance_at_end]),
    );
    return {
      ...existingSession,
      endedAt,
      questionStates: existingSession.questionStates.map((state) => ({
        ...state,
        fairChanceAtEnd: fairChanceByQuestionId.get(state.questionId) ?? null,
      })),
    };
  }
}
