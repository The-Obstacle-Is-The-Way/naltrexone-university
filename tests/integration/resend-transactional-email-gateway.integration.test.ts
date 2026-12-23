import { once } from 'node:events';
import { createServer, type IncomingMessage } from 'node:http';
import { text } from 'node:stream/consumers';
import { afterEach, assert, expect, it, vi } from 'vitest';
import { ResendTransactionalEmailGateway } from '@/src/adapters/gateways/resend-transactional-email-gateway';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

// DEBT-414 F21 checks the returned tag on the first real report after release.
it('sends the notice tag, payload and idempotency key through the Resend SDK over loopback', async () => {
  const deliveryId = crypto.randomUUID();
  const idempotencyKey = `renewal-notice/${deliveryId}`;
  const payload = Object.freeze({
    from: 'Notices <notices@example.com>',
    to: 'subscriber@example.com',
    replyTo: 'support@example.com',
    subject: 'Your renewal terms',
    html: '<p>Renewal terms</p>',
    text: 'Renewal terms',
  });
  const requests: { request: IncomingMessage; body: string }[] = [];
  await using server = createServer(async (request, response) => {
    requests.push({ request, body: await text(request) });
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ id: 'email_loopback' }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No TCP port');
  const origin = `http://127.0.0.1:${address.port}`;
  vi.stubEnv('RESEND_BASE_URL', origin);
  // Keep the test local even if a future SDK ignores RESEND_BASE_URL.
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== origin) throw new Error('Expected the loopback server');
    return realFetch(input, { ...init, redirect: 'error' });
  });

  const gateway = new ResendTransactionalEmailGateway({
    apiKey: 're_loopback',
  });
  await expect(
    gateway.send({ deliveryId, idempotencyKey, payload }),
  ).resolves.toEqual({ status: 'accepted', providerEventId: 'email_loopback' });
  expect(requests).toHaveLength(1);
  const [sent] = requests;
  assert.isDefined(sent);
  expect(sent.request.method).toBe('POST');
  expect(sent.request.url).toBe('/emails');
  expect(sent.request.headers.authorization).toBe('Bearer re_loopback');
  expect(sent.request.headers['idempotency-key']).toBe(idempotencyKey);
  const { replyTo, ...rest } = payload;
  expect(JSON.parse(sent.body)).toEqual({
    ...rest,
    reply_to: replyTo,
    tags: [{ name: 'renewal_notice_delivery_id', value: deliveryId }],
  });
});
