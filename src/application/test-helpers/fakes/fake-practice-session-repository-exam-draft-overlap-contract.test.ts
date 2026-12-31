import { createPracticeSession } from '@/src/domain/test-helpers';
import { runExamDraftOverlapContract } from '@/tests/shared/exam-draft-overlap-contract';
import { FakePracticeSessionRepository } from './fake-practice-session-repository';

runExamDraftOverlapContract('FakePracticeSessionRepository', async () => ({
  async seed() {
    const userId = crypto.randomUUID();
    const questionId = crypto.randomUUID();
    const session = createPracticeSession({
      userId,
      mode: 'exam',
      questionIds: [questionId],
      endedAt: null,
    });
    return {
      repository: new FakePracticeSessionRepository([session]),
      sessionId: session.id,
      userId,
      questionId,
      firstChoiceId: crypto.randomUUID(),
      secondChoiceId: crypto.randomUUID(),
    };
  },
}));
