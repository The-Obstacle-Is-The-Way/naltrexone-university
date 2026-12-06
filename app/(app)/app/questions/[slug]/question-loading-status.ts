// The question page's status while a question loads. The E2E helper
// waitForQuestionLoadingToFinish waits for this same text to go, so the two
// cannot drift apart again (BUG-388). It imports nothing, so Playwright can
// load it.
export const QUESTION_LOADING_STATUS = 'Loading question…';
