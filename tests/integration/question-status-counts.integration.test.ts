import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import * as schema from '@/db/schema';
import { DrizzleAttemptRepository } from '@/src/adapters/repositories/drizzle-attempt-repository';
import { DrizzleQuestionRepository } from '@/src/adapters/repositories/drizzle-question-repository';
import {
  AllQuestionProgressStatuses,
  answeredOutcome,
  type QuestionDifficulty,
} from '@/src/domain/value-objects';
import {
  cleanupAfterEach,
  closeConnection,
  createCleanupState,
  createIntegrationDb,
  createQuestion,
  createTag,
  createUser,
} from './helpers';
import {
  reviseQuestion,
  setQuestionState,
} from './question-state-test-helpers';

const { db, sql } = createIntegrationDb();
const cleanup = createCleanupState();

afterEach(async () => {
  await cleanupAfterEach(db, cleanup);
});

afterAll(async () => {
  await closeConnection(sql);
});

// BUG-398: Quick Practice's three badges come from one statement. Each must
// say what its own filter counts, or the badge and the practice it opens
// would disagree.
describe('DrizzleQuestionRepository.countPublishedCandidateIdsByStatus', () => {
  async function seedLearner() {
    const learner = await createUser(db, cleanup);
    const other = await createUser(db, cleanup);
    // Two tags on each question, so a join on both lists it twice.
    const tagIds: string[] = [];
    const tagSlugs: string[] = [];
    for (const name of ['first', 'second']) {
      const tag = await createTag(db, cleanup, {
        slug: `it-counts-${name}-${randomUUID()}`,
        kind: 'topic',
      });
      tagIds.push(tag.id);
      tagSlugs.push(tag.slug);
    }
    const question = (
      name: string,
      difficulty: QuestionDifficulty,
      tagged = true,
    ) =>
      createQuestion(db, cleanup, {
        slug: `it-counts-${name}-${randomUUID()}`,
        status: 'published',
        difficulty,
        ...(tagged ? { tagIds } : {}),
      });
    const fresh = await question('fresh', 'easy');
    const freshAndSaved = await question('fresh-saved', 'easy');
    const missed = await question('missed', 'easy');
    const missedAndSaved = await question('missed-saved', 'hard');
    const right = await question('right', 'hard');
    const corrected = await question('corrected', 'easy');
    const retiredAndSaved = await question('retired-saved', 'easy');
    const missedUntagged = await question('missed-untagged', 'easy', false);

    const attempts = new DrizzleAttemptRepository(db);
    for (const [answered, isCorrect] of [
      [missed, false],
      [missedAndSaved, false],
      [right, true],
      [corrected, true],
      [missedUntagged, false],
    ] as const) {
      await attempts.insert({
        userId: learner.id,
        questionId: answered.id,
        questionRevisionId: answered.revisionId,
        practiceSessionId: null,
        outcome: answeredOutcome(
          isCorrect ? answered.correctChoiceId : answered.incorrectChoiceId,
        ),
        isCorrect,
        timeSpentSeconds: 10,
      });
    }
    // ADR-022 Decision 4: practiced again, whatever its stored grade.
    await reviseQuestion(db, corrected, 'key');
    await db.insert(schema.bookmarks).values([
      { userId: learner.id, questionId: freshAndSaved.id },
      { userId: learner.id, questionId: missedAndSaved.id },
      { userId: learner.id, questionId: retiredAndSaved.id },
      { userId: other.id, questionId: fresh.id },
    ]);
    await setQuestionState(db, retiredAndSaved, 'retired');
    return { userId: learner.id, tagSlugs };
  }

  it("counts a learner's published questions in each status once", async () => {
    const { userId, tagSlugs } = await seedLearner();

    await expect(
      new DrizzleQuestionRepository(db).countPublishedCandidateIdsByStatus({
        userId,
        tagSlugs,
        difficulties: [],
      }),
    ).resolves.toEqual({ unanswered: 2, incorrect: 3, bookmarked: 2 });
  });

  it('counts every question as unanswered for a learner with no history', async () => {
    const { tagSlugs } = await seedLearner();
    const newcomer = await createUser(db, cleanup);

    await expect(
      new DrizzleQuestionRepository(db).countPublishedCandidateIdsByStatus({
        userId: newcomer.id,
        tagSlugs,
        difficulties: [],
      }),
    ).resolves.toEqual({ unanswered: 6, incorrect: 0, bookmarked: 0 });
  });

  it('agrees with each status counted on its own, for every mix of filters', async () => {
    const { userId, tagSlugs } = await seedLearner();
    const repository = new DrizzleQuestionRepository(db);

    for (const filters of [
      { userId, tagSlugs: [], difficulties: [] },
      { userId, tagSlugs, difficulties: [] },
      { userId, tagSlugs: [], difficulties: ['hard' as const] },
      { userId, tagSlugs, difficulties: ['easy' as const] },
    ]) {
      const separately: Record<string, number> = {};
      for (const status of AllQuestionProgressStatuses) {
        separately[status] = await repository.countPublishedCandidateIds({
          ...filters,
          statuses: [status],
        });
      }

      await expect(
        repository.countPublishedCandidateIdsByStatus(filters),
      ).resolves.toEqual(separately);
    }
  });
});
