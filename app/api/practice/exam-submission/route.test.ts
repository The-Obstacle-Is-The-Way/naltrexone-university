import { describe, expect, it, vi } from 'vitest';
import { createSummary } from '@/app/(app)/app/practice/[sessionId]/hooks/use-practice-session-exam-results-continuity.fixtures';
import type { RefusedRequest } from '@/lib/report-refused-request';
import { err, ok } from '@/src/adapters/controllers/action-result';
import { createExamSubmissionHandler } from './handler';

const SITE = 'https://example.org';
const submission = { sessionId: crypto.randomUUID(), onlyIfExpired: true };

function post(
  body: string,
  headers: Record<string, string> = { origin: SITE, host: 'example.org' },
) {
  return new Request(`${SITE}/api/practice/exam-submission`, {
    method: 'POST',
    headers,
    body,
  });
}

async function reportsNothing(refused: RefusedRequest) {
  throw new Error(`Reported ${refused.request}: ${refused.message}`);
}

describe('POST /api/practice/exam-submission', () => {
  it.each([ok(createSummary()), err('CONFLICT', 'Exam has time left')])(
    'hands the submission to the controller and returns its result as it is: %o',
    async (result) => {
      const finalizeExamAnswers = vi.fn(async () => result);

      const response = await createExamSubmissionHandler(
        finalizeExamAnswers,
        reportsNothing,
      )(post(JSON.stringify(submission)));

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual(result);
      expect(finalizeExamAnswers).toHaveBeenCalledWith(submission);
    },
  );

  it('accepts the site by the name a proxy in front of it was asked for', async () => {
    const response = await createExamSubmissionHandler(
      async () => ok(createSummary()),
      reportsNothing,
    )(
      post('{}', {
        origin: SITE,
        host: 'internal.example.net',
        'x-forwarded-host': 'example.org',
      }),
    );

    expect(response.status).toBe(200);
  });

  // Next checks this for a server action, and not for a route.
  it.each([
    { origin: 'https://elsewhere.example.net', host: 'example.org' },
    { origin: 'null', host: 'example.org' },
    { host: 'example.org' },
  ])('refuses a submission that is not from this site: %o', async (headers) => {
    const finalizeExamAnswers = vi.fn();
    const reported: RefusedRequest[] = [];

    const response = await createExamSubmissionHandler(
      finalizeExamAnswers,
      async (refused) => {
        reported.push(refused);
      },
    )(post(JSON.stringify(submission), headers));

    expect(response.status).toBe(403);
    expect(finalizeExamAnswers).not.toHaveBeenCalled();
    // DEBT-559: another site cannot send a learner's session with it. So a
    // signed-in learner meets this only if the check itself is wrong.
    expect(reported).toEqual([
      {
        request: 'finalizeExamAnswers',
        message: 'The submission seems to come from another site',
        fields: [],
      },
    ]);
  });

  it('refuses a body that is not JSON', async () => {
    const finalizeExamAnswers = vi.fn();

    const response = await createExamSubmissionHandler(
      finalizeExamAnswers,
      reportsNothing,
    )(post('not json'));

    expect(response.status).toBe(400);
    expect(finalizeExamAnswers).not.toHaveBeenCalled();
  });
});
