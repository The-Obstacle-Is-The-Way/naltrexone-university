import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { ok } from '@/src/adapters/controllers/action-result';
import { EXAM_SECONDS_PER_QUESTION } from '@/src/domain/services';
import { createPracticeSession, createUser } from '@/src/domain/test-helpers';
import { finalizeExamAnswers, submitExpiredExam } from './client-actions';
import {
  connectPageTo,
  createInMemoryServer,
} from './in-memory-server-test-helpers';
import { nextTurn, PageShell } from './page-shell-test-helpers';

const user = createUser({ id: crypto.randomUUID() });

async function createServer(
  seed: Parameters<typeof createInMemoryServer>[0] = {},
) {
  const server = createInMemoryServer({ user, ...seed });
  connectPageTo(server);
  await render(<PageShell>A page</PageShell>);
  return server;
}

afterEach(() => {
  vi.resetAllMocks();
});

describe('a request that the in-memory server refuses', () => {
  const submitExam = (sessionId: string = crypto.randomUUID()) =>
    finalizeExamAnswers({ sessionId, idempotencyKey: crypto.randomUUID() });

  it.fails('fails a test that does not expect the refusal', async () => {
    await createServer();
    await submitExam();
  });

  it.fails('fails a test that ends before the reply', async () => {
    await createServer();
    void submitExam();
  });

  it.fails('fails a test that keeps the request back', async () => {
    const server = await createServer();
    server.hold('finalizeExamAnswers');
    void submitExam();
  });

  it('passes a test that takes the refusal', async () => {
    const server = await createServer();
    await submitExam();

    expect(server.takeRefusals()).toEqual([
      { request: 'finalizeExamAnswers', code: 'NOT_FOUND' },
    ]);
  });

  it('passes a test that takes a refusal of the input check', async () => {
    const server = await createServer();
    await submitExam('not an id');

    expect(server.takeRefusals()).toEqual([
      { request: 'finalizeExamAnswers', code: 'VALIDATION_ERROR' },
    ]);
  });
});

it.each([
  { hold: 'hold', isDoneMeanwhile: false },
  { hold: 'holdReply', isDoneMeanwhile: true },
] as const)(
  'keeps a request on its way with $hold, done meanwhile: $isDoneMeanwhile',
  async ({ hold, isDoneMeanwhile }) => {
    const exam = createPracticeSession({
      id: crypto.randomUUID(),
      userId: user.id,
      mode: 'exam',
    });
    const server = await createServer({ sessions: [exam] });
    const letGo = server[hold]('finalizeExamAnswers');
    const replyHasCome = vi.fn();
    const reply = finalizeExamAnswers({
      sessionId: exam.id,
      idempotencyKey: crypto.randomUUID(),
    }).then(replyHasCome);

    await expect.poll(() => server.received).toEqual(['finalizeExamAnswers']);
    await nextTurn();
    expect(server.answered.has('finalizeExamAnswers')).toBe(isDoneMeanwhile);
    expect(replyHasCome).not.toHaveBeenCalled();

    letGo();
    await reply;
    expect(server.answered.has('finalizeExamAnswers')).toBe(true);
  },
);

it('says so when a page needs something that the in-memory server lacks', async () => {
  const { controllers } = await createServer();

  expect(controllers.createStripeWebhookDeps).toThrow('The in-memory server');
});

describe('a reply of the in-memory server', () => {
  class Tags {
    readonly names = ['Opioids'];
  }

  it.fails('fails the test if Next could not send it', async () => {
    const server = await createServer();
    await server.answer('getTags', async () => ok(new Tags()));
  });

  it('is a copy of what the server holds', async () => {
    const server = await createServer();
    const held = { names: ['Opioids'] };

    const reply = await server.answer('getTags', async () => ok(held));

    expect(reply).toEqual(ok(held));
    expect(reply.ok && reply.data).not.toBe(held);
  });
});

// It is not a server action: it goes through a route of its own.
describe('the submission at zero', () => {
  const submit = (sessionId: string) =>
    submitExpiredExam({
      sessionId,
      onlyIfExpired: true,
      idempotencyKey: crypto.randomUUID(),
    });
  const examWithSecondsLeft = (seconds: number) =>
    createPracticeSession({
      id: crypto.randomUUID(),
      userId: user.id,
      mode: 'exam',
      startedAt: new Date(
        Date.now() - (EXAM_SECONDS_PER_QUESTION - seconds) * 1_000,
      ),
    });

  it('ends the exam', async () => {
    const session = examWithSecondsLeft(0);
    const server = await createServer({ sessions: [session] });

    const reply = await submit(session.id);

    expect(reply).toMatchObject({ ok: true, data: { sessionId: session.id } });
    expect(server.answered).toEqual(new Set(['submitExpiredExam']));
  });

  it('comes back as a refusal if the exam has time left', async () => {
    const session = examWithSecondsLeft(30);
    const server = await createServer({ sessions: [session] });

    const reply = await submit(session.id);

    expect(reply).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect(server.takeRefusals()).toHaveLength(1);
  });
});
