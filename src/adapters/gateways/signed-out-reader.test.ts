import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, describe, expect, it } from 'vitest';
import { SignedOutReadUnanswered } from '@/src/adapters/jobs/preview-login-check';
import { createDeferred } from '@/tests/test-helpers/create-deferred';
import { createSignedOutReader } from './signed-out-reader';

const servers: http.Server[] = [];

async function listen(handler: http.RequestListener): Promise<URL> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve()),
  );
  const { port } = server.address() as AddressInfo;
  return new URL(`http://127.0.0.1:${port}/api/health`);
}

afterAll(() => {
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
});

// DEBT-542: the preview login check reads the `dev` alias as a stranger does.
describe('createSignedOutReader', () => {
  // Node's fetch, unlike a browser's, hands back a manual redirect's own
  // status and address, which is how the check tells Vercel's login apart.
  it("sends one GET and reads a redirect's status and address without following it, through Node's fetch", async () => {
    const requests: http.IncomingMessage[] = [];
    const url = await listen((request, response) => {
      requests.push(request);
      response.writeHead(302, {
        location: '/sign-in?synthetic=1',
      });
      response.end();
    });

    await expect(createSignedOutReader().read(url)).resolves.toEqual({
      status: 302,
      location: '/sign-in?synthetic=1',
    });
    // One request: the redirect was not followed.
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe('GET');
    expect(requests[0]?.url).toBe('/api/health');
    // Signed out: nothing that could identify the caller.
    expect(requests[0]?.headers.cookie).toBeUndefined();
    expect(requests[0]?.headers.authorization).toBeUndefined();
    // Undici puts these directives on the wire for a no-store request.
    expect(requests[0]?.headers['cache-control']).toBe('no-cache');
    expect(requests[0]?.headers.pragma).toBe('no-cache');
  });

  it('reads an answer that is not a redirect, with no address', async () => {
    const url = await listen((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"ok":true}');
    });

    await expect(createSignedOutReader().read(url)).resolves.toEqual({
      status: 200,
      location: null,
    });
  });

  // Releasing the unread body is cleanup: once the answer has arrived, a
  // failure there must not turn it into the check's own failure.
  it('keeps the answer when releasing its body fails', async () => {
    const reader = createSignedOutReader({
      fetchImpl: async () =>
        new Response(
          new ReadableStream({
            cancel() {
              throw new TypeError('cancel failed');
            },
          }),
          {
            status: 302,
            headers: { location: 'https://vercel.com/sso-api?url=x' },
          },
        ),
    });

    await expect(
      reader.read(new URL('https://example.com/api/health')),
    ).resolves.toEqual({
      status: 302,
      location: 'https://vercel.com/sso-api?url=x',
    });
  });

  it('returns the received headers before body cleanup finishes', async () => {
    const cleanup = createDeferred<void>();
    let cleanupStarted = false;
    const reader = createSignedOutReader({
      fetchImpl: async () =>
        new Response(
          new ReadableStream({
            cancel() {
              cleanupStarted = true;
              return cleanup.promise;
            },
          }),
          {
            status: 200,
          },
        ),
    });
    const answer = reader.read(new URL('https://example.invalid'));
    // One event-loop turn lets the reader finish all work on the received response.
    try {
      const outcome = await Promise.race([
        answer,
        new Promise<'still waiting'>((resolve) =>
          setImmediate(() => resolve('still waiting')),
        ),
      ]);
      expect(outcome).toEqual({ status: 200, location: null });
      expect(cleanupStarted).toBe(true);
    } finally {
      cleanup.resolve();
      await answer;
    }
  });

  it('rejects as unanswered when the request gets no answer in time', async () => {
    const url = await listen(() => {
      // Never answers.
    });

    await expect(
      createSignedOutReader({ timeoutMs: 50 }).read(url),
    ).rejects.toBeInstanceOf(SignedOutReadUnanswered);
  });

  it('preserves a timeout setup error so the job can alert', async () => {
    const reader = createSignedOutReader({ timeoutMs: -1 });
    await expect(
      reader.read(new URL('https://example.invalid')),
    ).rejects.toBeInstanceOf(RangeError);
  });

  it('rejects as unanswered on a network failure', async () => {
    const reader = createSignedOutReader({
      fetchImpl: async () => {
        throw new TypeError('fetch failed');
      },
    });

    await expect(
      reader.read(new URL('https://example.com/api/health')),
    ).rejects.toBeInstanceOf(SignedOutReadUnanswered);
  });
});
