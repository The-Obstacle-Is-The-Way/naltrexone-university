import { randomUUID } from 'node:crypto';
import { afterAll, afterEach } from 'vitest';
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
const cleanup = createCleanupState();

afterEach(async () => {
  await cleanupAfterEach(db, cleanup);
});

afterAll(async () => {
  await closeConnection(sql);
});

runExamDraftOverlapContract('DrizzlePracticeSessionRepository', async () => ({
  async seed() {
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
  },
}));
