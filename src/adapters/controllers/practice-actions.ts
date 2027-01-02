'use server';

import type { RequestOf } from '@/src/adapters/controllers/create-action';
// BUG-324: the practice actions a browser calls. A client chooses every
// argument, so each takes only its input; the controller, which also takes
// test dependencies, is not an action.
import * as controller from '@/src/adapters/controllers/practice-controller';

export async function startPracticeSession(
  input: RequestOf<typeof controller.startPracticeSession>,
) {
  return controller.startPracticeSession(input);
}

export async function countAvailableQuestions(
  input: RequestOf<typeof controller.countAvailableQuestions>,
) {
  return controller.countAvailableQuestions(input);
}

export async function countAvailableQuestionsByStatus(
  input: RequestOf<typeof controller.countAvailableQuestionsByStatus>,
) {
  return controller.countAvailableQuestionsByStatus(input);
}

export async function getIncompletePracticeSession(
  input: RequestOf<typeof controller.getIncompletePracticeSession>,
) {
  return controller.getIncompletePracticeSession(input);
}

export async function getCompletedSessionQuestionsWithFeedback(
  input: RequestOf<typeof controller.getCompletedSessionQuestionsWithFeedback>,
) {
  return controller.getCompletedSessionQuestionsWithFeedback(input);
}

export async function endPracticeSession(
  input: RequestOf<typeof controller.endPracticeSession>,
) {
  return controller.endPracticeSession(input);
}

export async function discardPracticeSession(
  input: RequestOf<typeof controller.discardPracticeSession>,
) {
  return controller.discardPracticeSession(input);
}

export async function finalizeExamAnswers(
  input: RequestOf<typeof controller.finalizeExamAnswers>,
) {
  return controller.finalizeExamAnswers(input);
}

export async function getPracticeSessionReview(
  input: RequestOf<typeof controller.getPracticeSessionReview>,
) {
  return controller.getPracticeSessionReview(input);
}

export async function saveExamDraftAnswer(
  input: RequestOf<typeof controller.saveExamDraftAnswer>,
) {
  return controller.saveExamDraftAnswer(input);
}

export async function getPracticeSessionSummary(
  input: RequestOf<typeof controller.getPracticeSessionSummary>,
) {
  return controller.getPracticeSessionSummary(input);
}

export async function getPracticeSessionTiming(
  input: RequestOf<typeof controller.getPracticeSessionTiming>,
) {
  return controller.getPracticeSessionTiming(input);
}

export async function setPracticeSessionQuestionMark(
  input: RequestOf<typeof controller.setPracticeSessionQuestionMark>,
) {
  return controller.setPracticeSessionQuestionMark(input);
}
