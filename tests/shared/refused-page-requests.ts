import { vi } from 'vitest';
import * as examSubmission from '@/app/(app)/app/shared/exam-submission';
import type { ActionResult } from '@/src/adapters/controllers/action-result';
import * as bookmarkActions from '@/src/adapters/controllers/bookmark-actions';
import * as bookmarkController from '@/src/adapters/controllers/bookmark-controller';
import * as practiceActions from '@/src/adapters/controllers/practice-actions';
import * as practiceController from '@/src/adapters/controllers/practice-controller';
import * as questionActions from '@/src/adapters/controllers/question-actions';
import * as questionController from '@/src/adapters/controllers/question-controller';
import * as questionFeedbackActions from '@/src/adapters/controllers/question-feedback-actions';
import * as questionFeedbackController from '@/src/adapters/controllers/question-feedback-controller';
import * as questionViewActions from '@/src/adapters/controllers/question-view-actions';
import * as questionViewController from '@/src/adapters/controllers/question-view-controller';
import * as tagActions from '@/src/adapters/controllers/tag-actions';
import * as tagController from '@/src/adapters/controllers/tag-controller';
import type { Logger } from '@/src/application/ports/logger';
import { FakeLogger } from '@/src/application/test-helpers/fakes';

type Reply = Promise<ActionResult<unknown>>;
type PageRequest = (input: unknown) => Reply;
type ServerAnswer = (
  input: unknown,
  deps: undefined,
  options: { loadContainer: () => Promise<never>; logger: Logger },
) => Reply;

type PageRequestCheck = {
  name: string;
  request: PageRequest;
  answer: ServerAnswer;
};

/** Each request that these actions send, with what answers it on the server. */
function pair<TRequests extends { [Name in keyof TRequests]: PageRequest }>(
  requests: TRequests,
  answers: { [Name in keyof TRequests]: ServerAnswer },
) {
  const pairs: PageRequestCheck[] = [];
  for (const name in requests)
    pairs.push({ name, request: requests[name], answer: answers[name] });
  return pairs;
}

const PAGE_REQUESTS = [
  ...pair(bookmarkActions, bookmarkController),
  ...pair(practiceActions, practiceController),
  ...pair(questionActions, questionController),
  ...pair(questionFeedbackActions, questionFeedbackController),
  ...pair(questionViewActions, questionViewController),
  ...pair(tagActions, tagController),
  ...pair(examSubmission, {
    submitExpiredExam: practiceController.finalizeExamAnswers,
  }),
];

const notedCalls = new WeakSet<object>();
let sentRequests: (PageRequestCheck & { input: unknown })[] = [];
let expectedRefusals: string[] = [];

function noteRequests(check: PageRequestCheck): void {
  for (const call of vi.mocked(check.request).mock.calls) {
    if (notedCalls.has(call)) continue;
    notedCalls.add(call);
    const [input] = call;
    sentRequests.push({ ...check, input });
  }
}

// A test can clear its mocks in a hook that runs before the check does. Every
// way to clear or reset a mock calls its `mockClear`.
for (const check of PAGE_REQUESTS) {
  const mock = vi.mocked(check.request);
  const clear = mock.mockClear.bind(mock);
  mock.mockClear = () => {
    noteRequests(check);
    return clear();
  };
}

/** For a test about refusals, which the in-memory server has given it. */
export function expectRefusals(
  refusals: readonly { request: string; code: string }[],
): void {
  for (const { request, code } of refusals)
    if (code === 'VALIDATION_ERROR') expectedRefusals.push(request);
}

/** Whether the test expects this refusal, which then counts as met. */
function isExpected(name: string): boolean {
  const index = expectedRefusals.indexOf(name);
  if (index < 0) return false;
  expectedRefusals.splice(index, 1);
  return true;
}

async function stopAfterTheInputCheck(): Promise<never> {
  throw new Error('The server took this input');
}

/**
 * Asks the server's own code about each request that a page under test has
 * sent, and fails if it would refuse one. A reply that a test makes up accepts
 * anything, so no test noticed that rating a reopened question and sending a
 * report without details were always refused (BUG-403, BUG-406).
 *
 * It sees what the input check refuses. What a use case refuses, such as an
 * answer named with a session it is not part of (BUG-415), takes the in-memory
 * server to see.
 */
export async function failOnRefusedPageRequests(): Promise<void> {
  for (const check of PAGE_REQUESTS) noteRequests(check);
  const requests = sentRequests;
  sentRequests = [];

  const refused: string[] = [];
  for (const { name, answer, input } of requests) {
    const reply = await answer(input, undefined, {
      loadContainer: stopAfterTheInputCheck,
      logger: new FakeLogger(),
    });
    if (reply.ok || reply.error.code !== 'VALIDATION_ERROR') continue;
    if (isExpected(name)) continue;
    refused.push(
      `  ${name}(${JSON.stringify(input)}): ${JSON.stringify(reply.error.fieldErrors ?? reply.error.message)}`,
    );
  }
  expectedRefusals = [];
  if (refused.length > 0)
    throw new Error(
      ['The server refuses what this page sent:', ...refused].join('\n'),
    );
}
