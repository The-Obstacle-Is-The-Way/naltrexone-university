import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { createPracticeSession, createUser } from '@/src/domain/test-helpers';
import { finalizeExamAnswers, submitExpiredExam } from './client-actions';
import {
  connectPageTo,
  createInMemoryServer,
} from './in-memory-server-test-helpers';
import { PageShell } from './page-shell-test-helpers';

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
  const submitUnknownExam = () =>
    finalizeExamAnswers({
      sessionId: crypto.randomUUID(),
      idempotencyKey: crypto.randomUUID(),
    });

  it.fails('fails a test that does not expect the refusal', async () => {
    await createServer();
    await submitUnknownExam();
  });

  it('passes a test that takes the refusal', async () => {
    const server = await createServer();
    await submitUnknownExam();

    expect(server.takeRefusals()).toEqual([
      { request: 'finalizeExamAnswers', code: 'NOT_FOUND' },
    ]);
  });
});

it('answers the submission at zero, which is not a server action', async () => {
  const session = createPracticeSession({
    id: crypto.randomUUID(),
    userId: user.id,
    mode: 'exam',
    startedAt: new Date(0),
  });
  const server = await createServer({ sessions: [session] });

  const reply = await submitExpiredExam({
    sessionId: session.id,
    onlyIfExpired: true,
    idempotencyKey: crypto.randomUUID(),
  });

  expect(reply.ok).toBe(true);
  expect(server.answered).toEqual(new Set(['submitExpiredExam']));
});
