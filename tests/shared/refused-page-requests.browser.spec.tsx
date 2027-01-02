import { afterEach, describe, expect, it, vi } from 'vitest';
import * as clientActions from '@/app/(app)/app/shared/client-actions';
import { submitExpiredExam } from '@/app/(app)/app/shared/exam-submission';
import { rateQuestion } from '@/src/adapters/controllers/question-feedback-actions';
import { ok } from '@/tests/test-helpers/ok';
import { failOnRefusedPageRequests } from './refused-page-requests';

const accepted = {
  questionId: crypto.randomUUID(),
  attemptId: crypto.randomUUID(),
  practiceSessionId: null,
  rating: 'helpful' as const,
  idempotencyKey: crypto.randomUUID(),
};
// What BUG-403 sent for a reopened question.
const refused = { ...accepted, attemptId: 'restored' };

afterEach(() => {
  vi.resetAllMocks();
});

describe('a page request answered by a reply that the test makes up', () => {
  it('passes if the server takes it', async () => {
    vi.mocked(rateQuestion).mockResolvedValue(ok({ rating: 'helpful' }));
    await clientActions.rateQuestion(accepted);

    await expect(failOnRefusedPageRequests()).resolves.toBeUndefined();
  });

  it('fails once, with its name and field, if the server refuses it', async () => {
    vi.mocked(rateQuestion).mockResolvedValue(ok({ rating: 'helpful' }));
    await clientActions.rateQuestion(refused);

    await expect(failOnRefusedPageRequests()).rejects.toThrow(
      /rateQuestion\(.*"attemptId":"restored".*\): \{"attemptId":\[/,
    );
    await expect(failOnRefusedPageRequests()).resolves.toBeUndefined();
  });

  it.fails('fails the test that sent it', async () => {
    vi.mocked(rateQuestion).mockResolvedValue(ok({ rating: 'helpful' }));
    await clientActions.rateQuestion(refused);
  });

  describe('in a test that clears its mocks before the check', () => {
    afterEach(() => {
      vi.clearAllMocks();
    });

    it.fails('fails that test too', async () => {
      vi.mocked(rateQuestion).mockResolvedValue(ok({ rating: 'helpful' }));
      await clientActions.rateQuestion(refused);
    });
  });
});

it.each(Object.entries(clientActions))(
  'looks at every request a page can send: %s',
  async (name, request) => {
    vi.mocked(submitExpiredExam).mockRejectedValue(new Error('No network'));
    // @ts-expect-error No page sends null.
    await request(null).catch(() => undefined);

    await expect(failOnRefusedPageRequests()).rejects.toThrow(
      `  ${name}(null): `,
    );
  },
);
