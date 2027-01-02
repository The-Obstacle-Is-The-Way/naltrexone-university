import { reportRefusedRequest } from '@/lib/report-refused-request';
import type { RequestOf } from '@/src/adapters/controllers/create-action';
import { finalizeExamAnswers } from '@/src/adapters/controllers/practice-controller';
import { createExamSubmissionHandler } from './handler';

export const maxDuration = 30;

// A request can hold anything: the controller checks it. The controller also
// takes test dependencies. A request gives only the input.
export const POST = createExamSubmissionHandler(
  (input) =>
    finalizeExamAnswers(input as RequestOf<typeof finalizeExamAnswers>),
  reportRefusedRequest,
);
