import { randomUUID } from 'node:crypto';
import { afterAll, afterEach } from 'vitest';
import { DrizzleQuestionRepository } from '@/src/adapters/repositories/drizzle-question-repository';
import {
  runSessionQuestionOutlineContract,
  type SeededRevisions,
} from '@/tests/shared/session-question-outline-contract';
import {
  addCurrentRevision,
  cleanupAfterEach,
  closeConnection,
  createCleanupState,
  createIntegrationDb,
  createQuestion,
} from './helpers';

const { db, sql } = createIntegrationDb();
const cleanup = createCleanupState();

afterEach(async () => {
  await cleanupAfterEach(db, cleanup);
});

afterAll(async () => {
  await closeConnection(sql);
});

// `createQuestion`'s first revision is easy and keys B; the helper's current
// revision is hard and keys C.
async function twoRevisions(): Promise<SeededRevisions> {
  const question = await createQuestion(db, cleanup, {
    slug: `it-outline-${randomUUID()}`,
    status: 'published',
    difficulty: 'easy',
  });
  const { revisionId } = await addCurrentRevision(db, question.id);
  return {
    questionId: question.id,
    currentRevisionId: revisionId,
    earlierRevisionId: question.revisionId,
  };
}

runSessionQuestionOutlineContract('DrizzleQuestionRepository', async () => ({
  async seed() {
    return {
      repository: new DrizzleQuestionRepository(db),
      questions: [await twoRevisions(), await twoRevisions()],
    };
  },
}));
