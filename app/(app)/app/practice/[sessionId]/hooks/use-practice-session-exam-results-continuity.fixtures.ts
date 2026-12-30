import type {
  EndPracticeSessionOutput,
  GetCompletedSessionQuestionsWithFeedbackOutput,
} from '@/src/adapters/controllers/practice-controller';

const sessionId = crypto.randomUUID();

export function createSummary(
  input?: Partial<EndPracticeSessionOutput>,
): EndPracticeSessionOutput {
  return {
    sessionId,
    endedAt: '2026-02-07T00:20:00.000Z',
    mode: 'exam',
    questionCount: 3,
    totals: {
      answered: 3,
      scored: 3,
      correct: 2,
      accuracy: 2 / 3,
      durationSeconds: 180,
    },
    ...input,
  };
}

export function createPostExamReviewRow(input: {
  questionId: string;
  order: number;
  isAvailable?: boolean;
  isCorrect?: boolean;
}): GetCompletedSessionQuestionsWithFeedbackOutput['rows'][number] {
  if (input.isAvailable === false) {
    return {
      isAvailable: false,
      availability: null,
      questionId: input.questionId,
      order: input.order,
      isAnswered: true,
      isCorrect: false,
      isOmitted: false,
      markedForReview: false,
    };
  }

  const selectedChoiceId = crypto.randomUUID();
  const otherChoiceId = crypto.randomUUID();
  const isCorrect = input.isCorrect ?? true;
  return {
    isAvailable: true,
    availability: 'available',
    superseded: false,
    answerKeyChanged: false,
    questionId: input.questionId,
    slug: `${input.questionId}-slug`,
    stemMd: `Stem for ${input.questionId}`,
    difficulty: 'easy',
    order: input.order,
    isAnswered: true,
    isCorrect,
    isOmitted: false,
    markedForReview: false,
    choices: [
      { id: selectedChoiceId, label: 'A', textMd: 'Choice A' },
      { id: otherChoiceId, label: 'B', textMd: 'Choice B' },
    ],
    selectedChoiceId,
    correctChoiceId: isCorrect ? selectedChoiceId : otherChoiceId,
    explanationMd: `Explanation for ${input.questionId}`,
    referenceMd: null,
    choiceExplanations: [],
  };
}

export function createPostExamReview(
  ...rows: GetCompletedSessionQuestionsWithFeedbackOutput['rows']
): GetCompletedSessionQuestionsWithFeedbackOutput {
  return {
    sessionId,
    mode: 'exam',
    totalCount: rows.length,
    answeredCount: rows.filter((row) => row.isAnswered).length,
    markedCount: rows.filter((row) => row.markedForReview).length,
    rows,
  };
}
