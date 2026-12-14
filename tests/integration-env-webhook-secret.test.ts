import { readFileSync } from 'node:fs';
import { parse } from 'dotenv';
import { describe, expect, it } from 'vitest';

// A Clerk signing secret is `whsec_` followed by the base64 of the key.
// tests/integration/webhook-signature-ingress.integration.test.ts signs a real
// request with .env.test's value, and Clerk verifies it with standardwebhooks.
// From 1.4.2 that library decodes the key as strict padded base64 and throws
// on anything else; 1.3.0 decoded the old value, `dummy`, to the same three
// bytes Node's Buffer gives the test. So the committed value has to be real
// base64, or the signed request fails with a 400.
describe('.env.test Clerk webhook signing secret', () => {
  it('is whsec_ followed by canonical padded base64', () => {
    // dotenv is what tests/integration/setup.ts loads the file with.
    const secret =
      parse(readFileSync('.env.test')).CLERK_WEBHOOK_SIGNING_SECRET ?? '';
    const encodedKey = secret.slice('whsec_'.length);

    expect(secret.startsWith('whsec_')).toBe(true);
    expect(encodedKey).not.toBe('');
    expect(Buffer.from(encodedKey, 'base64').toString('base64')).toBe(
      encodedKey,
    );
  });
});
