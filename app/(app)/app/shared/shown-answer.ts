import type { SubmitAnswerOutput } from '@/src/application/use-cases/submit-answer';

/**
 * The answer on screen with its result. An answer reopened from its session has
 * no attempt ID, because the server does not send one. Its session and question
 * identify the attempt, so nothing may stand in for the ID.
 */
export type ShownAnswer = Omit<SubmitAnswerOutput, 'attemptId'> & {
  attemptId: SubmitAnswerOutput['attemptId'] | null;
};
