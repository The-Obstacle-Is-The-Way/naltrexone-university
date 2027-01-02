'use server';

// BUG-324: the bookmark actions a browser calls. A client chooses every
// argument, so each takes only its input; the controller, which also takes
// test dependencies, is not an action.
import * as controller from '@/src/adapters/controllers/bookmark-controller';
import type { RequestOf } from '@/src/adapters/controllers/create-action';

export async function setBookmark(
  input: RequestOf<typeof controller.setBookmark>,
) {
  return controller.setBookmark(input);
}

export async function getBookmarkQuestionIds(
  input: RequestOf<typeof controller.getBookmarkQuestionIds>,
) {
  return controller.getBookmarkQuestionIds(input);
}

export async function getBookmarkStatus(
  input: RequestOf<typeof controller.getBookmarkStatus>,
) {
  return controller.getBookmarkStatus(input);
}
