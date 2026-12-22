import { createPublicKey, type KeyObject } from 'node:crypto';

// DEBT-503 item 5: with `jwtKey`, Clerk's middleware verifies session tokens
// without fetching Clerk's signing keys from the Backend API. A key Clerk
// misreads would fail every token, so only a 2048-bit RSA key with exponent
// 65537 is accepted. `@clerk/backend` 3.31.4 could read no other: it stripped
// the PEM's newlines, header and trailer, then this fixed prefix and suffix,
// and took what remained as the modulus. Since 3.36.0 it imports an RSA key of
// any size, so this check is now stricter than Clerk's.
const PEM_HEADER = '-----BEGIN PUBLIC KEY-----';
const PEM_TRAILER = '-----END PUBLIC KEY-----';
const RSA_PREFIX = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA';
const RSA_SUFFIX = 'IDAQAB';

function publicKeyFrom(pem: string): KeyObject | undefined {
  if (!pem.startsWith(PEM_HEADER) || !pem.endsWith(PEM_TRAILER)) {
    return undefined;
  }
  try {
    return createPublicKey(pem);
  } catch {
    return undefined;
  }
}

// The modulus, as `@clerk/backend` 3.31.4 read it.
function modulusAsClerkReadsIt(pem: string): string {
  return pem
    .replace(/\r\n|\n|\r/g, '')
    .replace(PEM_HEADER, '')
    .replace(PEM_TRAILER, '')
    .replace(RSA_PREFIX, '')
    .replace(RSA_SUFFIX, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

/**
 * The configured key in the form Clerk reads, or undefined when none is set.
 * A key pasted on one line with escaped newlines has them restored. Throws
 * for anything but a 2048-bit RSA public key; the message holds no key.
 */
export function parseClerkJwtKey(raw: string | undefined): string | undefined {
  const pem = raw?.trim().replaceAll('\\n', '\n');
  if (!pem) return undefined;
  const key = publicKeyFrom(pem);
  if (!key) throw new Error('CLERK_JWT_KEY is not a public key in PEM form');
  const jwk = key.export({ format: 'jwk' });
  if (
    key.asymmetricKeyType !== 'rsa' ||
    jwk.e !== 'AQAB' ||
    modulusAsClerkReadsIt(pem) !== jwk.n
  ) {
    throw new Error('CLERK_JWT_KEY is not an RSA 2048 key Clerk can read');
  }
  return pem;
}

/** A JSON Web Key Set, as Clerk's Frontend API serves it. */
export type PublishedKeySet = { keys: unknown[] };

/**
 * Whether an answer is a key set at all. Only a key set can show that the
 * configured key is wrong; any other answer says nothing about it.
 */
export function isPublishedKeySet(value: unknown): value is PublishedKeySet {
  return (
    typeof value === 'object' &&
    value !== null &&
    'keys' in value &&
    Array.isArray(value.keys)
  );
}

/**
 * Whether the configured key is one Clerk publishes for the instance, in the
 * JSON Web Key Set its Frontend API serves at `/.well-known/jwks.json`.
 */
export function matchesPublishedClerkKeys(
  pem: string,
  published: PublishedKeySet,
): boolean {
  const { n, e } = createPublicKey(pem).export({ format: 'jwk' });
  return published.keys.some(
    (key: unknown) =>
      typeof key === 'object' &&
      key !== null &&
      'n' in key &&
      'e' in key &&
      key.n === n &&
      key.e === e,
  );
}
