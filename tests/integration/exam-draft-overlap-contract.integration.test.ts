import { randomUUID } from 'node:crypto';
import { sql as drizzleSql } from 'drizzle-orm';
import { afterAll, afterEach, expect, it } from 'vitest';
import { DrizzlePracticeSessionRepository } from '@/src/adapters/repositories/drizzle-practice-session-repository';
import { runExamDraftOverlapContract } from '@/tests/shared/exam-draft-overlap-contract';
import {
  cleanupAfterEach,
  closeConnection,
  createCleanupState,
  createIntegrationDb,
  createQuestion,
  createUser,
} from './helpers';

const { db, sql } = createIntegrationDb();
const other = createIntegrationDb();
const cleanup = createCleanupState();

afterEach(async () => {
  await cleanupAfterEach(db, cleanup);
});

afterAll(async () => {
  await closeConnection(other.sql);
  await closeConnection(sql);
});

async function seed() {
  const repository = new DrizzlePracticeSessionRepository(db);
  const user = await createUser(db, cleanup);
  const question = await createQuestion(db, cleanup, {
    slug: `it-exam-draft-overlap-${randomUUID()}`,
    status: 'published',
    difficulty: 'easy',
  });
  const session = await repository.create({
    userId: user.id,
    mode: 'exam',
    paramsJson: {
      count: 1,
      tagSlugs: [],
      difficulties: [],
      questionIds: [question.id],
    },
  });
  return {
    repository,
    sessionId: session.id,
    userId: user.id,
    questionId: question.id,
    firstChoiceId: question.correctChoiceId,
    secondChoiceId: question.incorrectChoiceId,
  };
}

runExamDraftOverlapContract('DrizzlePracticeSessionRepository', async () => ({
  seed,
}));

it('retries a time-only write blocked behind another connection saving a choice', async () => {
  const { repository, sessionId, userId, questionId, firstChoiceId } =
    await seed();
  const item = { sessionId, userId, questionId };
  const [waiter] = await other.sql<
    { pid: number }[]
  >`select pg_backend_pid() as pid`;
  if (!waiter) throw new Error('Missing second connection');
  const { waitingSave } = await db.transaction(async (tx) => {
    await new DrizzlePracticeSessionRepository(tx).saveDraftAnswer({
      ...item,
      selectedChoiceId: firstChoiceId,
      cumulativeMs: 10_000,
    });
    // The second connection reads the unmodified row. Hold the first write
    // until Postgres confirms that the other UPDATE is waiting for it.
    const waitingSave = new DrizzlePracticeSessionRepository(other.db)
      .saveDraftAnswer({
        ...item,
        selectedChoiceId: null,
        cumulativeMs: 60_000,
      })
      .then(
        (state) => ({ state }),
        (error: unknown) => ({ error }),
      );
    await expect
      .poll(
        async () => {
          const [row] = await tx.execute<{ waiting: boolean }>(
            drizzleSql`select pg_backend_pid() = any(pg_blocking_pids(${waiter.pid})) as waiting`,
          );
          return row?.waiting;
        },
        { timeout: 2_000 },
      )
      .toBe(true);
    return { waitingSave };
  });

  const kept = {
    draftSelectedChoiceId: firstChoiceId,
    draftCumulativeMs: 60_000,
  };
  await expect(waitingSave).resolves.toMatchObject({ state: kept });
  const reloaded = await repository.findByIdAndUserId(sessionId, userId);
  expect(reloaded?.questionStates).toMatchObject([kept]);
});

it('ignores an older save even if it carries more time', async () => {
  const {
    repository,
    sessionId,
    userId,
    questionId,
    firstChoiceId,
    secondChoiceId,
  } = await seed();
  const item = { sessionId, userId, questionId };
  const current = await repository.saveDraftAnswer({
    ...item,
    selectedChoiceId: firstChoiceId,
    cumulativeMs: 10_000,
  });
  if (!current.draftSavedAt) throw new Error('Missing draft timestamp');
  const earlier = new Date(current.draftSavedAt.getTime() - 1);
  const stale = new DrizzlePracticeSessionRepository(other.db, () => earlier);
  await expect(
    stale.saveDraftAnswer({
      ...item,
      selectedChoiceId: secondChoiceId,
      cumulativeMs: 20_000,
    }),
  ).resolves.toEqual(current);
  const reloaded = await repository.findByIdAndUserId(sessionId, userId);
  expect(reloaded?.questionStates).toEqual([current]);
});
