import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { NextFetchEvent } from 'next/dist/server/web/spec-extension/fetch-event';
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  restoreProcessEnv,
  snapshotProcessEnv,
} from '@/tests/shared/process-env';
import {
  clerkCallFailure,
  clerkRefreshFailureCode,
} from './clerk-call-failures';

vi.mock('server-only', () => ({}));

const ORIGINAL_ENV = snapshotProcessEnv();
const FRONTEND_API = 'clerk.example.com';
// Clerk's session-token category. Since @clerk/backend 3.28.0, Clerk signs out
// a session token whose header lacks it, before verifying or refreshing it.
const SESSION_TOKEN_CATEGORY = 'cl_B7d4PD111AAA';
const PUBLISHABLE_KEY = `pk_live_${Buffer.from(`${FRONTEND_API}$`).toString('base64')}`;
// Clerk names the refresh cookie with a suffix derived from the publishable key.
const REFRESH_COOKIE = `__refresh_${createHash('sha1')
  .update(PUBLISHABLE_KEY)
  .digest('base64')
  .replace(/\+/g, '-')
  .replace(/\//g, '_')
  .slice(0, 8)}`;

type ClerkApiAnswer = (path: string) => Response | undefined;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
// The body of Clerk's 429 is undocumented; the refresh reason carries its code.
const refused = () =>
  json(429, { errors: [{ code: 'too_many_requests', message: 'Too many' }] });

// A production instance's signing key, its public half as Clerk's keys
// endpoint serves it, and a session token it signed.
function signingKey() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const kid = `ins_${crypto.randomUUID()}`;
  const part = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  return {
    keys: {
      keys: [{ ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256' }],
    },
    token(expiresInSeconds: number) {
      const now = Math.floor(Date.now() / 1000);
      const unsigned = `${part({ alg: 'RS256', typ: 'JWT', kid, cat: SESSION_TOKEN_CATEGORY })}.${part(
        {
          sid: 'sess_sdk',
          sub: 'user_sdk',
          iss: `https://${FRONTEND_API}`,
          // Clerk names the origin that requested the token.
          azp: 'https://example.com',
          iat: now - 120,
          nbf: now - 130,
          exp: now + expiresInSeconds,
        },
      )}`;
      const signature = sign(
        'RSA-SHA256',
        Buffer.from(unsigned),
        privateKey,
      ).toString('base64url');
      return `${unsigned}.${signature}`;
    },
  };
}

// A page load, or a script's fetch of a protected route: there, as for a
// server action, proxy.ts's `auth.protect()` answers a signed-out visitor
// with Clerk's 404 rewrite, whose auth reason Clerk joins to its own.
type ClerkRequest = 'document' | 'protected-fetch';

const REQUEST_HEADERS: Record<ClerkRequest, Record<string, string>> = {
  document: { accept: 'text/html', 'sec-fetch-dest': 'document' },
  'protected-fetch': { accept: 'application/json', 'sec-fetch-dest': 'empty' },
};

// Runs the real Clerk middleware for a request, answering its Backend API
// calls by path.
async function clerkAnswerTo(
  url: string,
  cookie: string,
  answer: ClerkApiAnswer,
  kind: ClerkRequest = 'document',
) {
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = PUBLISHABLE_KEY;
  process.env.CLERK_SECRET_KEY = 'sk_live_sdk';
  const paths: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const path = new URL(input instanceof Request ? input.url : String(input))
      .pathname;
    paths.push(path);
    return answer(path) ?? json(500, { errors: [] });
  });
  const { clerkMiddleware } = await import('@clerk/nextjs/server');
  const request = new NextRequest(url, {
    headers: { cookie, ...REQUEST_HEADERS[kind] },
  });
  const middleware =
    kind === 'protected-fetch'
      ? clerkMiddleware(async (auth) => {
          await auth.protect();
        })
      : clerkMiddleware();
  const response = await middleware(
    request,
    new NextFetchEvent({ request, page: '/', context: undefined }),
  );
  if (!response) throw new Error('Clerk middleware gave no answer');
  return { request, response, paths };
}

function signedInCookies(token: string) {
  const now = Math.floor(Date.now() / 1000);
  // Well before the token's issue time: a client signed in later than its
  // token was issued gets a handshake, so a second boundary crossed between
  // the two clock reads would otherwise change the answer.
  return `__session=${token}; __client_uat=${now - 600}; ${REFRESH_COOKIE}=refresh_sdk`;
}

// DEBT-503 item 3, against the installed SDK: each failure is read from the
// answer the real Clerk middleware gives when Clerk refuses that call.
describe('Clerk calls the real middleware fails silently', () => {
  afterEach(() => {
    restoreProcessEnv(ORIGINAL_ENV);
    vi.restoreAllMocks();
    // Clerk caches its signing keys per module instance.
    vi.resetModules();
  });

  // Clerk documents no rate limit for its keys endpoint, so this fails only
  // in an outage or a network failure.
  it('names a failed signing-key fetch, which leaves a signed-in visitor signed out', async () => {
    const key = signingKey();

    const { request, response, paths } = await clerkAnswerTo(
      'https://example.com/app/dashboard',
      signedInCookies(key.token(60)),
      (path) => (path === '/v1/jwks' ? json(503, { errors: [] }) : undefined),
    );

    expect(paths).toContain('/v1/jwks');
    expect(response.headers.get('x-clerk-auth-status')).toBe('signed-out');
    expect(clerkCallFailure(request, response)).toBe('keys');
  });

  it('names a refused refresh, which redirects through a handshake', async () => {
    const key = signingKey();

    const { request, response, paths } = await clerkAnswerTo(
      'https://example.com/app/dashboard',
      signedInCookies(key.token(-60)),
      (path) => {
        if (path === '/v1/jwks') return json(200, key.keys);
        if (path === '/v1/sessions/sess_sdk/refresh') return refused();
        return undefined;
      },
    );

    expect(paths).toContain('/v1/sessions/sess_sdk/refresh');
    expect(response.headers.get('x-clerk-auth-status')).toBe('handshake');
    expect(clerkCallFailure(request, response)).toBe('refresh');
    expect(clerkRefreshFailureCode(response)).toBe('too_many_requests');
  });

  // A script's fetch cannot follow a handshake, so Clerk signs it out and
  // auth.protect() answers with the rewrite.
  it('names a failed signing-key fetch behind a protected fetch, whose auth reason Clerk joins to its rewrite', async () => {
    const key = signingKey();

    const { request, response } = await clerkAnswerTo(
      'https://example.com/api/protected',
      signedInCookies(key.token(60)),
      (path) => (path === '/v1/jwks' ? json(503, { errors: [] }) : undefined),
      'protected-fetch',
    );

    expect(response.headers.get('x-clerk-auth-reason')).toBe(
      'protect-rewrite, jwk-remote-failed-to-load',
    );
    expect(clerkCallFailure(request, response)).toBe('keys');
  });

  it('names a refused refresh behind a protected fetch, whose auth reason Clerk joins to its rewrite', async () => {
    const key = signingKey();

    const { request, response, paths } = await clerkAnswerTo(
      'https://example.com/api/protected',
      signedInCookies(key.token(-60)),
      (path) => {
        if (path === '/v1/jwks') return json(200, key.keys);
        if (path === '/v1/sessions/sess_sdk/refresh') return refused();
        return undefined;
      },
      'protected-fetch',
    );

    expect(paths).toContain('/v1/sessions/sess_sdk/refresh');
    expect(response.headers.get('x-clerk-auth-reason')).toMatch(
      /^protect-rewrite, session-token-expired-refresh-/,
    );
    expect(clerkCallFailure(request, response)).toBe('refresh');
    expect(clerkRefreshFailureCode(response)).toBe('too_many_requests');
  });

  it('names a refused handshake nonce lookup, which signs the visitor out', async () => {
    const { request, response, paths } = await clerkAnswerTo(
      'https://example.com/app/dashboard?__clerk_handshake_nonce=nonce_sdk',
      '',
      (path) =>
        path === '/v1/clients/handshake_payload' ? refused() : undefined,
    );

    expect(paths).toEqual(['/v1/clients/handshake_payload']);
    expect(response.headers.get('x-clerk-auth-status')).toBe('signed-out');
    expect(clerkCallFailure(request, response)).toBe('handshake');
  });

  // Clerk falls back to a cookie of the nonce's name when the query has none.
  it('names a refused handshake nonce lookup whose nonce came in a cookie', async () => {
    const { request, response, paths } = await clerkAnswerTo(
      'https://example.com/app/dashboard',
      '__clerk_handshake_nonce=nonce_sdk',
      (path) =>
        path === '/v1/clients/handshake_payload' ? refused() : undefined,
    );

    expect(paths).toEqual(['/v1/clients/handshake_payload']);
    expect(response.headers.get('x-clerk-auth-status')).toBe('signed-out');
    expect(clerkCallFailure(request, response)).toBe('handshake');
  });

  it('names nothing for a nonce lookup that answers a signed-out client', async () => {
    const { request, response } = await clerkAnswerTo(
      'https://example.com/app/dashboard?__clerk_handshake_nonce=nonce_sdk',
      '',
      (path) =>
        path === '/v1/clients/handshake_payload'
          ? json(200, {
              directives: [
                '__client_uat=0; Path=/; Domain=example.com; Secure; SameSite=Lax',
              ],
            })
          : undefined,
    );

    expect(response.headers.get('x-clerk-auth-status')).toBe('signed-out');
    expect(clerkCallFailure(request, response)).toBeNull();
  });

  it('names nothing for a signed-in visitor', async () => {
    const warned = vi.spyOn(console, 'warn');
    const key = signingKey();

    const { request, response } = await clerkAnswerTo(
      'https://example.com/app/dashboard',
      signedInCookies(key.token(60)),
      (path) => (path === '/v1/jwks' ? json(200, key.keys) : undefined),
    );

    // A signed-in answer passes its state on in the forwarded request headers.
    expect(
      response.headers.get('x-middleware-request-x-clerk-auth-status'),
    ).toBe('signed-in');
    expect(clerkCallFailure(request, response)).toBeNull();
    // Clerk warns about a session token unlike its own, which a later
    // version will reject.
    expect(warned).not.toHaveBeenCalled();
  });
});
