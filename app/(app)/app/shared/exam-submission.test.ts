import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSummary } from '@/app/(app)/app/practice/[sessionId]/hooks/use-practice-session-exam-results-continuity.fixtures';
import { err, ok } from '@/src/adapters/controllers/action-result';
import { submitExpiredExam } from './exam-submission';

const submission = { sessionId: crypto.randomUUID() };

function answerWith(response: Response) {
  const fetchStub = vi.fn(async () => response);
  vi.stubGlobal('fetch', fetchStub);
  return fetchStub;
}

describe('submitExpiredExam', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_DEPLOYMENT_ID', undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each([ok(createSummary()), err('CONFLICT', 'Exam has time left')])(
    'posts the submission to its own route and returns the result: %o',
    async (result) => {
      const fetchStub = answerWith(Response.json(result));

      await expect(submitExpiredExam(submission)).resolves.toEqual(result);

      expect(fetchStub).toHaveBeenCalledExactlyOnceWith(
        '/api/practice/exam-submission',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(submission),
        },
      );
    },
  );

  it('asks for the release the page came from', async () => {
    vi.stubEnv('NEXT_DEPLOYMENT_ID', 'dpl_page');
    const fetchStub = answerWith(Response.json(ok(createSummary())));

    await submitExpiredExam(submission);

    expect(fetchStub).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        headers: {
          'content-type': 'application/json',
          'x-deployment-id': 'dpl_page',
        },
      }),
    );
  });

  // The page shows the message, so it is for the learner. The cause is for us.
  it.each([
    {
      failure: 'the server answers 500',
      fetchStub: async () => new Response('<html></html>', { status: 500 }),
      cause: new Error('Status 500'),
    },
    {
      failure: 'the learner is signed out, and gets a 404, as on Vercel',
      fetchStub: async () => new Response('<html></html>', { status: 404 }),
      cause: new Error('Status 404'),
    },
    {
      failure: 'the learner is signed out, and gets the sign-in page',
      fetchStub: async () => new Response('<html></html>'),
      cause: expect.any(SyntaxError),
    },
    {
      failure: 'the reply is cut off',
      fetchStub: async () => new Response('{"ok":'),
      cause: expect.any(SyntaxError),
    },
    {
      failure: 'there is no network',
      fetchStub: async () => {
        throw new TypeError('Failed to fetch');
      },
      cause: new TypeError('Failed to fetch'),
    },
  ])('says what to do when $failure', async ({ fetchStub, cause }) => {
    vi.stubGlobal('fetch', fetchStub);

    await expect(submitExpiredExam(submission)).rejects.toMatchObject({
      message: 'Your exam could not be submitted. Please try again.',
      cause,
    });
  });
});
