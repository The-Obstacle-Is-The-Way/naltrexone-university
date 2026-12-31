import {
  and,
  asc,
  desc,
  eq,
  exists,
  inArray,
  isNull,
  notInArray,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import type {
  Choice,
  Question,
  QuestionRevision,
  QuestionTag,
  Tag,
} from '@/db/schema';
import {
  attempts,
  bookmarks,
  choices,
  practiceSessions,
  questionHolds,
  questionRevisions,
  questions,
  questionTags,
  questionWithdrawals,
  tags,
} from '@/db/schema';
import { ApplicationError } from '@/src/application/errors';
import type {
  PerStatusQuestionFilters,
  QuestionFilters,
  QuestionRepository,
  QuestionRevisionBinding,
} from '@/src/application/ports/repositories';
import { answerKeyChanged, type KeyChoice } from '@/src/domain/services';
import {
  deriveQuestionAvailability,
  isValidChoiceLabel,
  NO_QUESTION_OVERLAY,
  type QuestionAvailability,
  type QuestionOverlay,
  type QuestionProgressStatus,
} from '@/src/domain/value-objects';
import type { DrizzleDb } from '../shared/database-types';
import { getActiveExamVisibilityCondition } from './shared/active-exam-visibility';
import { latestAttemptRankSql } from './shared/latest-attempt-rank-sql';
import {
  answeredRevisionsSql,
  answerKeyCorrectedSql,
  keyCorrectedRevisionsOn,
  keyCorrectedRevisionsSql,
} from './shared/score-eligibility-sql';

function isNonEmptyArray<T>(
  values: readonly T[],
): values is readonly [T, ...T[]] {
  return values.length > 0;
}

// ADR-021 phase 2a: content and choices come from the question's current
// revision, not the legacy columns or every choice of the question.
const questionRelations = {
  currentRevision: { with: { choices: true } },
  questionTags: {
    with: {
      tag: true,
    },
  },
} as const;

type RevisionWithChoices = QuestionRevision & { choices: Choice[] };

type QuestionRowWithRelations = Question & {
  currentRevision: RevisionWithChoices | null;
  questionTags: Array<QuestionTag & { tag: Tag }>;
};

// Composite keys make a session state's or attempt's revision one of its
// question's, so any other binding is a broken invariant.
function brokenBinding(binding: QuestionRevisionBinding): ApplicationError {
  return new ApplicationError(
    'INTERNAL_ERROR',
    `Revision ${binding.questionRevisionId} is not a revision of question ${binding.questionId}`,
  );
}

export class DrizzleQuestionRepository implements QuestionRepository {
  constructor(private readonly db: DrizzleDb) {}

  private buildPublishedCandidateWhere(filters: QuestionFilters): {
    hasTagFilter: boolean;
    where: SQL;
  } {
    const hasDifficultyFilter = filters.difficulties.length > 0;
    const hasTagFilter = filters.tagSlugs.length > 0;
    const statuses = filters.statuses ?? [];

    const whereParts: [SQL, ...SQL[]] = [eq(questions.status, 'published')];

    if (hasDifficultyFilter) {
      // ADR-021 phase 2a: the difficulty the learner is shown is the current
      // revision's.
      whereParts.push(
        exists(
          this.db
            .select({ one: sql`1` })
            .from(questionRevisions)
            .where(
              and(
                eq(questionRevisions.id, questions.currentRevisionId),
                inArray(questionRevisions.difficulty, [
                  ...filters.difficulties,
                ]),
              ),
            ),
        ),
      );
    }

    if (isNonEmptyArray(statuses)) {
      if (typeof filters.userId !== 'string') {
        throw new ApplicationError(
          'VALIDATION_ERROR',
          'userId is required when filtering by status',
        );
      }

      const userId = filters.userId;
      const [firstStatus, ...remainingStatuses] = statuses;
      const firstStatusCondition = this.buildStatusCondition(
        firstStatus,
        userId,
      );
      const remainingStatusConditions = remainingStatuses.map((status) =>
        this.buildStatusCondition(status, userId),
      );
      const statusCondition =
        remainingStatusConditions.length === 0
          ? firstStatusCondition
          : (or(firstStatusCondition, ...remainingStatusConditions) ??
            firstStatusCondition);
      whereParts.push(statusCondition);
    }

    const baseWhere = and(...whereParts) ?? whereParts[0];

    return {
      hasTagFilter,
      where: hasTagFilter
        ? (and(baseWhere, inArray(tags.slug, [...filters.tagSlugs])) ??
          baseWhere)
        : baseWhere,
    };
  }

  async findPublishedById(id: string) {
    const row = await this.db.query.questions.findFirst({
      where: and(eq(questions.id, id), eq(questions.status, 'published')),
      with: questionRelations,
    });

    // Published, so available whatever its overlay.
    return row ? this.toDomain(row, NO_QUESTION_OVERLAY) : null;
  }

  async findPublishedBySlug(slug: string) {
    const row = await this.db.query.questions.findFirst({
      where: and(eq(questions.slug, slug), eq(questions.status, 'published')),
      with: questionRelations,
    });

    return row ? this.toDomain(row, NO_QUESTION_OVERLAY) : null;
  }

  async findIdBySlug(slug: string) {
    const [row] = await this.db
      .select({ id: questions.id })
      .from(questions)
      .where(eq(questions.slug, slug))
      .limit(1);
    return row?.id ?? null;
  }

  async findByIdForSession(item: QuestionRevisionBinding) {
    const [question] = await this.findByIdsForSession([item]);
    return question ?? null;
  }

  async findByIdsForSession(items: readonly QuestionRevisionBinding[]) {
    return this.findByBindings(items);
  }

  async findOutlinesForSession(items: readonly QuestionRevisionBinding[]) {
    if (items.length === 0) return [];

    const rows = await this.db
      .select({
        question: {
          id: questions.id,
          slug: questions.slug,
          status: questions.status,
          currentRevisionId: questions.currentRevisionId,
        },
        revision: {
          id: questionRevisions.id,
          stemMd: questionRevisions.stemMd,
          difficulty: questionRevisions.difficulty,
        },
      })
      .from(questions)
      .leftJoin(
        questionRevisions,
        and(
          eq(questionRevisions.questionId, questions.id),
          inArray(
            questionRevisions.id,
            items.map((item) => item.questionRevisionId),
          ),
        ),
      )
      .where(
        inArray(
          questions.id,
          items.map((item) => item.questionId),
        ),
      );
    const overlays = await this.overlaysOf(
      rows
        .filter(({ question }) => question.status !== 'published')
        .map(({ question }) => question.id),
    );
    const bound = rows.flatMap(({ question, revision }) =>
      revision ? [{ question, revision }] : [],
    );
    const keyChangedIds = await this.revisionsWithChangedKey(
      bound.map(({ question, revision }) => ({
        revisionId: revision.id,
        currentRevisionId: question.currentRevisionId,
      })),
    );

    const questionIds = new Set(rows.map(({ question }) => question.id));
    const boundByRevisionId = new Map(
      bound.map((row) => [row.revision.id, row]),
    );
    return items.flatMap((item) => {
      if (!questionIds.has(item.questionId)) return [];
      const row = boundByRevisionId.get(item.questionRevisionId);
      if (row?.question.id !== item.questionId) throw brokenBinding(item);
      const { question, revision } = row;
      return [
        {
          id: question.id,
          slug: question.slug,
          stemMd: revision.stemMd,
          difficulty: revision.difficulty,
          availability: deriveQuestionAvailability(
            question.status,
            overlays.get(question.id) ?? NO_QUESTION_OVERLAY,
          ),
          answerKeyChanged: keyChangedIds.has(revision.id),
        },
      ];
    });
  }

  async findAvailabilityByIds(questionIds: readonly string[]) {
    if (questionIds.length === 0)
      return new Map<string, QuestionAvailability>();
    const rows = await this.db
      .select({ id: questions.id, status: questions.status })
      .from(questions)
      .where(inArray(questions.id, [...questionIds]));
    const overlays = await this.overlaysOf(
      rows.filter((row) => row.status !== 'published').map((row) => row.id),
    );
    return new Map(
      rows.map((row) => [
        row.id,
        deriveQuestionAvailability(
          row.status,
          overlays.get(row.id) ?? NO_QUESTION_OVERLAY,
        ),
      ]),
    );
  }

  // ADR-021: a session item or attempt shows the revision it is bound to.
  private async findByBindings(bindings: readonly QuestionRevisionBinding[]) {
    if (bindings.length === 0) return [];

    const byId = inArray(
      questions.id,
      bindings.map((binding) => binding.questionId),
    );
    const rows = await this.db.query.questions.findMany({
      where: byId,
      with: questionRelations,
    });
    const rowById = new Map(rows.map((row) => [row.id, row]));
    // Most items are bound to their question's current revision, which the
    // read above holds, so only a superseded one is read again.
    const supersededRevisionIds = new Set(
      bindings.flatMap((binding) => {
        const row = rowById.get(binding.questionId);
        return row && row.currentRevisionId !== binding.questionRevisionId
          ? [binding.questionRevisionId]
          : [];
      }),
    );
    const supersededRevisions =
      supersededRevisionIds.size === 0
        ? []
        : await this.db.query.questionRevisions.findMany({
            where: inArray(questionRevisions.id, [...supersededRevisionIds]),
            with: { choices: true },
          });

    const overlays = await this.overlaysOf(
      rows.filter((row) => row.status !== 'published').map((row) => row.id),
    );
    const revisionById = new Map<string, RevisionWithChoices>(
      [
        ...rows.flatMap((row) => row.currentRevision ?? []),
        ...supersededRevisions,
      ].map((revision) => [revision.id, revision]),
    );
    return bindings.flatMap((binding) => {
      const row = rowById.get(binding.questionId);
      if (!row) return [];
      const revision = revisionById.get(binding.questionRevisionId);
      if (revision?.questionId !== row.id) throw brokenBinding(binding);
      return [
        this.toDomain(
          row,
          overlays.get(row.id) ?? NO_QUESTION_OVERLAY,
          revision,
        ),
      ];
    });
  }

  async listPublishedCandidateIds(filters: QuestionFilters) {
    const { hasTagFilter, where } = this.buildPublishedCandidateWhere(filters);

    const baseOrderBy = [desc(questions.createdAt), asc(questions.id)] as const;

    const baseQuery = this.db
      .select({ id: questions.id, createdAt: questions.createdAt })
      .from(questions);

    const query = hasTagFilter
      ? baseQuery
          .innerJoin(questionTags, eq(questionTags.questionId, questions.id))
          .innerJoin(tags, eq(tags.id, questionTags.tagId))
          .where(where)
          .groupBy(questions.id, questions.createdAt)
      : baseQuery.where(where);

    const rows = await query.orderBy(...baseOrderBy);

    return rows.map((r) => r.id);
  }

  async countPublishedCandidateIds(filters: QuestionFilters): Promise<number> {
    const { hasTagFilter, where } = this.buildPublishedCandidateWhere(filters);

    const baseQuery = this.db
      .select({ count: sql<number>`count(distinct ${questions.id})::int` })
      .from(questions);

    const query = hasTagFilter
      ? baseQuery
          .innerJoin(questionTags, eq(questionTags.questionId, questions.id))
          .innerJoin(tags, eq(tags.id, questionTags.tagId))
          .where(where)
      : baseQuery.where(where);

    const [row] = await query;
    return row?.count ?? 0;
  }

  // One statement with a filtered count per status, so a learner's three
  // badges cost one read (BUG-398).
  async countPublishedCandidateIdsByStatus({
    userId,
    tagSlugs,
    difficulties,
  }: PerStatusQuestionFilters) {
    const { hasTagFilter, where } = this.buildPublishedCandidateWhere({
      tagSlugs,
      difficulties,
    });
    const countOf = (status: QuestionProgressStatus) =>
      sql<number>`(count(distinct ${questions.id}) filter (where ${this.buildStatusCondition(status, userId)}))::int`;

    const baseQuery = this.db
      .select({
        unanswered: countOf('unanswered'),
        incorrect: countOf('incorrect'),
        bookmarked: countOf('bookmarked'),
      })
      .from(questions);

    const query = hasTagFilter
      ? baseQuery
          .innerJoin(questionTags, eq(questionTags.questionId, questions.id))
          .innerJoin(tags, eq(tags.id, questionTags.tagId))
          .where(where)
      : baseQuery.where(where);

    const [row] = await query;
    return row ?? { unanswered: 0, incorrect: 0, bookmarked: 0 };
  }

  private latestAttemptRowsSubquery(userId: string) {
    return this.db
      .select({
        questionId: attempts.questionId,
        isCorrect: attempts.isCorrect,
        questionRevisionId: attempts.questionRevisionId,
        selectedChoiceId: attempts.selectedChoiceId,
        attemptRank: latestAttemptRankSql({
          questionId: attempts.questionId,
          answeredAt: attempts.answeredAt,
          id: attempts.id,
        }).as('attempt_rank'),
      })
      .from(attempts)
      .leftJoin(
        practiceSessions,
        eq(attempts.practiceSessionId, practiceSessions.id),
      )
      .where(
        and(eq(attempts.userId, userId), getActiveExamVisibilityCondition()),
      )
      .as('latest_attempt_rows');
  }

  private buildStatusCondition(
    status: QuestionProgressStatus,
    userId: string,
  ): SQL {
    switch (status) {
      case 'unanswered':
        // `attempts.questionId` is NOT NULL (db/schema.ts), so the NOT IN subquery
        // cannot return NULL and is safe from NULL-related semantics. If
        // `attempts.questionId` ever becomes nullable, prefer a NOT EXISTS / LEFT
        // JOIN pattern instead.
        return notInArray(
          questions.id,
          this.db
            .selectDistinct({ questionId: attempts.questionId })
            .from(attempts)
            .leftJoin(
              practiceSessions,
              eq(attempts.practiceSessionId, practiceSessions.id),
            )
            .where(
              and(
                eq(attempts.userId, userId),
                getActiveExamVisibilityCondition(),
              ),
            ),
        );
      case 'incorrect': {
        const latestAttemptRows = this.latestAttemptRowsSubquery(userId);
        // ADR-022 Decision 4: a latest answer graded on a key corrected since
        // is practised again, whatever its stored grade.
        return inArray(
          questions.id,
          this.db
            .select({ questionId: latestAttemptRows.questionId })
            .from(latestAttemptRows)
            .leftJoin(
              keyCorrectedRevisionsSql(answeredRevisionsSql(userId)),
              keyCorrectedRevisionsOn(latestAttemptRows.questionRevisionId),
            )
            .where(
              and(
                eq(latestAttemptRows.attemptRank, 1),
                or(
                  eq(latestAttemptRows.isCorrect, false),
                  answerKeyCorrectedSql(
                    sql`${latestAttemptRows.selectedChoiceId} is not null`,
                  ),
                ),
              ),
            ),
        );
      }
      case 'bookmarked':
        return inArray(
          questions.id,
          this.db
            .select({ questionId: bookmarks.questionId })
            .from(bookmarks)
            .where(eq(bookmarks.userId, userId)),
        );
      default: {
        const _exhaustive: never = status;
        throw new ApplicationError(
          'INTERNAL_ERROR',
          `Unhandled QuestionProgressStatus: ${_exhaustive}`,
        );
      }
    }
  }

  // ADR-022 Decision 1: the overlay on each question that is not published,
  // read only for those, so a read of published questions costs nothing more.
  // A hold is found through the question's revisions, whose key leads with
  // the question; holds have no index that does.
  private async overlaysOf(
    questionIds: readonly string[],
  ): Promise<Map<string, QuestionOverlay>> {
    if (questionIds.length === 0) return new Map();
    const ids = [...questionIds];
    const withdrawn = await this.db
      .selectDistinct({ questionId: questionWithdrawals.questionId })
      .from(questionWithdrawals)
      .where(inArray(questionWithdrawals.questionId, ids));
    const held = await this.db
      .selectDistinct({ questionId: questionRevisions.questionId })
      .from(questionRevisions)
      .innerJoin(
        questionHolds,
        and(
          eq(questionHolds.questionRevisionId, questionRevisions.id),
          isNull(questionHolds.liftedAt),
        ),
      )
      .where(inArray(questionRevisions.questionId, ids));
    const withdrawnIds = new Set(withdrawn.map((row) => row.questionId));
    const heldIds = new Set(held.map((row) => row.questionId));
    return new Map(
      ids.map((id) => [
        id,
        { withdrawn: withdrawnIds.has(id), underReview: heldIds.has(id) },
      ]),
    );
  }

  // ADR-022 Decision 4: the revisions whose answer key their question's
  // current revision changes. Choices are read only for a superseded revision,
  // so an outline of current questions costs nothing more.
  private async revisionsWithChangedKey(
    bound: readonly { revisionId: string; currentRevisionId: string }[],
  ): Promise<ReadonlySet<string>> {
    const superseded = bound.filter(
      ({ revisionId, currentRevisionId }) => revisionId !== currentRevisionId,
    );
    if (superseded.length === 0) return new Set();
    const rows = await this.db
      .select({
        revisionId: choices.questionRevisionId,
        label: choices.label,
        textMd: choices.textMd,
        isCorrect: choices.isCorrect,
      })
      .from(choices)
      .where(
        and(
          eq(choices.isCorrect, true),
          inArray(choices.questionRevisionId, [
            ...new Set(
              superseded.flatMap(({ revisionId, currentRevisionId }) => [
                revisionId,
                currentRevisionId,
              ]),
            ),
          ]),
        ),
      );
    const keyByRevisionId = Map.groupBy(rows, (row) => row.revisionId);
    const keyOf = (revisionId: string): readonly KeyChoice[] =>
      keyByRevisionId.get(revisionId) ?? [];
    return new Set(
      superseded
        .filter(({ revisionId, currentRevisionId }) =>
          answerKeyChanged(keyOf(revisionId), keyOf(currentRevisionId)),
        )
        .map(({ revisionId }) => revisionId),
    );
  }

  private toDomain(
    row: QuestionRowWithRelations,
    overlay: QuestionOverlay,
    content: RevisionWithChoices | null = row.currentRevision,
  ) {
    // Only the seed writes questions, and it mirrors each into a revision in
    // the same transaction.
    if (!content) {
      throw new ApplicationError(
        'INTERNAL_ERROR',
        `Question ${row.id} has no current revision`,
      );
    }
    const mappedChoices = content.choices.map((c) => {
      if (!isValidChoiceLabel(c.label)) {
        throw new ApplicationError(
          'INTERNAL_ERROR',
          `Invalid choice label "${c.label}" for choice ${c.id}`,
        );
      }

      return {
        id: c.id,
        questionId: c.questionId,
        label: c.label,
        textMd: c.textMd,
        isCorrect: c.isCorrect,
        explanationMd: c.explanationMd,
        sortOrder: c.sortOrder,
      };
    });

    return {
      id: row.id,
      revisionId: content.id,
      isCurrentRevision: content.id === row.currentRevisionId,
      // ADR-022 Decision 4: the current revision is loaded with the question,
      // so the comparison costs no query.
      answerKeyChanged:
        content.id !== row.currentRevisionId &&
        row.currentRevision !== null &&
        answerKeyChanged(content.choices, row.currentRevision.choices),
      slug: row.slug,
      stemMd: content.stemMd,
      explanationMd: content.explanationMd,
      referenceMd: content.referenceMd ?? null,
      difficulty: content.difficulty,
      status: row.status,
      availability: deriveQuestionAvailability(row.status, overlay),
      choices: mappedChoices.sort((a, b) => a.sortOrder - b.sortOrder),
      tags: row.questionTags.map((qt) => ({
        id: qt.tag.id,
        slug: qt.tag.slug,
        name: qt.tag.name,
        kind: qt.tag.kind,
      })),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
