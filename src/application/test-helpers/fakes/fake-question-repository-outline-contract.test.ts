import { createChoice, createQuestion } from '@/src/domain/test-helpers';
import { runSessionQuestionOutlineContract } from '@/tests/shared/session-question-outline-contract';
import { FakeQuestionRepository } from './fake-question-repository';

function twoRevisions(name: string) {
  const questionId = crypto.randomUUID();
  const revision = (
    label: 'earlier' | 'current',
    difficulty: 'easy' | 'hard',
    correct: 'B' | 'C',
  ) =>
    createQuestion({
      id: questionId,
      revisionId: crypto.randomUUID(),
      slug: name,
      stemMd: `# ${name}, ${label}`,
      difficulty,
      choices: [
        createChoice({ questionId, label: 'A', textMd: 'Choice A' }),
        createChoice({
          questionId,
          label: correct,
          textMd: `Choice ${correct}`,
          isCorrect: true,
          sortOrder: 2,
        }),
      ],
    });
  const current = revision('current', 'hard', 'C');
  const earlier = revision('earlier', 'easy', 'B');
  return {
    // Listed current first, as the fake reads revisions.
    listed: [current, earlier],
    seeded: {
      questionId,
      currentRevisionId: current.revisionId,
      earlierRevisionId: earlier.revisionId,
    },
  };
}

runSessionQuestionOutlineContract('FakeQuestionRepository', async () => ({
  async seed() {
    const first = twoRevisions('first');
    const second = twoRevisions('second');
    return {
      repository: new FakeQuestionRepository([
        ...first.listed,
        ...second.listed,
      ]),
      questions: [first.seeded, second.seeded],
    };
  },
}));
