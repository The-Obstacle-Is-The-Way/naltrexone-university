'use server';

import type { RequestOf } from '@/src/adapters/controllers/create-action';
// BUG-324: the question actions a browser calls. A client chooses every
// argument, so each takes only its input; the controller, which also takes
// test dependencies, is not an action.
import * as controller from '@/src/adapters/controllers/question-controller';

export async function getNextQuestion(
  input: RequestOf<typeof controller.getNextQuestion>,
) {
  return controller.getNextQuestion(input);
}

export async function getSessionQuestion(
  input: RequestOf<typeof controller.getSessionQuestion>,
) {
  return controller.getSessionQuestion(input);
}

export async function submitAnswer(
  input: RequestOf<typeof controller.submitAnswer>,
) {
  return controller.submitAnswer(input);
}
