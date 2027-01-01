import { finalizeExamAnswers } from '@/src/adapters/controllers/practice-controller';
import { createExamSubmissionHandler } from './handler';

export const maxDuration = 30;

// The controller also takes test dependencies. A request gives only the input.
export const POST = createExamSubmissionHandler((input) =>
  finalizeExamAnswers(input),
);
