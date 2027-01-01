import { describe, expect, it } from 'vitest';
import type { RefusedRequest } from '@/lib/report-refused-request';
import type { ActionResult } from './action-result';
import * as billing from './billing-controller';
import * as bookmark from './bookmark-controller';
import * as practice from './practice-controller';
import * as question from './question-controller';
import * as feedback from './question-feedback-controller';
import * as view from './question-view-controller';
import * as review from './review-controller';
import * as stats from './stats-controller';
import * as tag from './tag-controller';

type Request = (
  input: unknown,
  deps: undefined,
  options: { reportRefusal: (refused: RefusedRequest) => Promise<void> },
) => Promise<ActionResult<unknown>>;

const requests: Record<string, Request> = {
  ...billing,
  ...bookmark,
  ...practice,
  ...question,
  ...feedback,
  ...view,
  ...review,
  ...stats,
  ...tag,
};

// The server draws these from an address, and a visitor can type that.
const DRAWN_FROM_AN_ADDRESS = [
  'getAttemptedQuestions',
  'getBookmarks',
  'getSessionHistory',
  'getUserStats',
];

// DEBT-559: the alert names the broken button, so each request must report
// under its own name.
describe('the name under which a refused request is reported', () => {
  it.each(Object.entries(requests))('%s', async (name, request) => {
    const reported: string[] = [];

    const reply = await request('not what any page sends', undefined, {
      reportRefusal: async (refused) => {
        reported.push(refused.request);
      },
    });

    expect(reply).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
    expect(reported).toEqual(
      DRAWN_FROM_AN_ADDRESS.includes(name) ? [] : [name],
    );
  });
});
