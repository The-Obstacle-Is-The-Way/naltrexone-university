import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PUBLIC_SITE_ORIGIN } from '@/lib/public-routes';
import {
  restoreProcessEnv,
  snapshotProcessEnv,
} from '@/tests/shared/process-env';

// A 32-byte base64 key, the shape Next.js reads.
const ACTION_KEY = Buffer.alloc(32, 7).toString('base64');
// 64 hex characters, the shape .env.example documents.
const CONSENT_SECRET = Buffer.alloc(32, 9).toString('hex');

vi.mock('server-only', () => ({}));

const ORIGINAL_ENV = snapshotProcessEnv();

describe('env', () => {
  afterEach(() => {
    restoreProcessEnv(ORIGINAL_ENV);
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it('logs and throws when env schema validation fails', async () => {
    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    process.env.DATABASE_URL = 'not-a-url';

    vi.resetModules();

    await expect(import('@/lib/env')).rejects.toThrow(
      'Invalid environment variables',
    );
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0]?.[0]).toBe('Invalid environment variables:');
  });

  it('allows missing Clerk keys when NEXT_PUBLIC_SKIP_CLERK=true', async () => {
    process.env.DATABASE_URL =
      'postgresql://postgres:postgres@localhost:5432/db';
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000';

    process.env.STRIPE_SECRET_KEY = 'sk_test_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = 'pk_test_dummy';
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY = 'price_dummy_monthly';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL = 'price_dummy_annual';

    process.env.NEXT_PUBLIC_SKIP_CLERK = 'true';
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    delete process.env.VERCEL_ENV;

    vi.resetModules();

    await expect(import('@/lib/env')).resolves.toHaveProperty('env');
  });

  it('rejects a configured Resend API key without the provider prefix', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    process.env.DATABASE_URL =
      'postgresql://postgres:postgres@localhost:5432/db';
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000';
    process.env.STRIPE_SECRET_KEY = 'sk_test_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = 'pk_test_dummy';
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY = 'price_dummy_monthly';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL = 'price_dummy_annual';
    process.env.NEXT_PUBLIC_SKIP_CLERK = 'true';
    process.env.RESEND_API_KEY = 'not-a-resend-key';

    vi.resetModules();

    await expect(import('@/lib/env')).rejects.toThrow(
      'Invalid environment variables',
    );
  });

  it('rejects a configured Resend webhook secret without the signing-secret prefix', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    process.env.DATABASE_URL =
      'postgresql://postgres:postgres@localhost:5432/db';
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000';
    process.env.STRIPE_SECRET_KEY = 'sk_test_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = 'pk_test_dummy';
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY = 'price_dummy_monthly';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL = 'price_dummy_annual';
    process.env.NEXT_PUBLIC_SKIP_CLERK = 'true';
    process.env.RESEND_WEBHOOK_SECRET = 'not-a-signing-secret';

    vi.resetModules();

    await expect(import('@/lib/env')).rejects.toThrow(
      'Invalid environment variables',
    );
  });

  it('reads a next Stripe webhook secret for an endpoint migration', async () => {
    process.env.DATABASE_URL =
      'postgresql://postgres:postgres@localhost:5432/db';
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000';
    process.env.STRIPE_SECRET_KEY = 'sk_test_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = 'pk_test_dummy';
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY = 'price_dummy_monthly';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL = 'price_dummy_annual';
    process.env.NEXT_PUBLIC_SKIP_CLERK = 'true';
    delete process.env.VERCEL_ENV;
    process.env.STRIPE_WEBHOOK_SECRET_NEXT = 'whsec_next_endpoint';

    vi.resetModules();

    await expect(import('@/lib/env')).resolves.toMatchObject({
      env: { STRIPE_WEBHOOK_SECRET_NEXT: 'whsec_next_endpoint' },
    });
  });

  it("rejects a next Stripe webhook secret that isn't a signing secret", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    process.env.DATABASE_URL =
      'postgresql://postgres:postgres@localhost:5432/db';
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000';
    process.env.STRIPE_SECRET_KEY = 'sk_test_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = 'pk_test_dummy';
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY = 'price_dummy_monthly';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL = 'price_dummy_annual';
    process.env.NEXT_PUBLIC_SKIP_CLERK = 'true';
    delete process.env.VERCEL_ENV;
    // A pasted endpoint response instead of its `secret` field.
    process.env.STRIPE_WEBHOOK_SECRET_NEXT = '{"id":"we_123"}';

    vi.resetModules();

    await expect(import('@/lib/env')).rejects.toThrow(
      'Invalid environment variables',
    );
  });

  it('rejects a configured consent-state secret that is too short', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    process.env.DATABASE_URL =
      'postgresql://postgres:postgres@localhost:5432/db';
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000';
    process.env.STRIPE_SECRET_KEY = 'sk_test_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = 'pk_test_dummy';
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_dummy';
    process.env.CONSENT_STATE_SECRET = 'too-short';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY = 'price_dummy_monthly';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL = 'price_dummy_annual';
    process.env.NEXT_PUBLIC_SKIP_CLERK = 'true';

    vi.resetModules();

    await expect(import('@/lib/env')).rejects.toThrow(
      'Invalid environment variables',
    );
  });

  it('allows NEXT_PUBLIC_SKIP_CLERK=true when VERCEL_ENV is not production', async () => {
    delete process.env.VERCEL_ENV;

    process.env.DATABASE_URL =
      'postgresql://postgres:postgres@localhost:5432/db';
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000';

    process.env.STRIPE_SECRET_KEY = 'sk_test_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = 'pk_test_dummy';
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY = 'price_dummy_monthly';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL = 'price_dummy_annual';

    process.env.NEXT_PUBLIC_SKIP_CLERK = 'true';
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

    vi.resetModules();

    await expect(import('@/lib/env')).resolves.toHaveProperty('env');
  });

  it('rejects NEXT_PUBLIC_SKIP_CLERK=true on Vercel production deploys', async () => {
    process.env.DATABASE_URL =
      'postgresql://postgres:postgres@localhost:5432/db';
    process.env.NEXT_PUBLIC_APP_URL = PUBLIC_SITE_ORIGIN;

    process.env.STRIPE_SECRET_KEY = 'sk_test_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = 'pk_test_dummy';
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY = 'price_dummy_monthly';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL = 'price_dummy_annual';

    process.env.VERCEL_ENV = 'production';
    process.env.CONSENT_STATE_SECRET = CONSENT_SECRET;
    process.env.NEXT_PUBLIC_SKIP_CLERK = 'true';

    process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY = ACTION_KEY;

    vi.resetModules();

    await expect(import('@/lib/env')).rejects.toThrow(
      'NEXT_PUBLIC_SKIP_CLERK must not be true in production',
    );
  });

  it('allows NEXT_PUBLIC_SKIP_CLERK=true on Vercel preview', async () => {
    process.env.VERCEL_ENV = 'preview';
    process.env.CONSENT_STATE_SECRET = CONSENT_SECRET;

    process.env.DATABASE_URL =
      'postgresql://postgres:postgres@localhost:5432/db';
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000';

    process.env.STRIPE_SECRET_KEY = 'sk_test_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = 'pk_test_dummy';
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY = 'price_dummy_monthly';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL = 'price_dummy_annual';

    process.env.NEXT_PUBLIC_SKIP_CLERK = 'true';
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

    process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY = ACTION_KEY;

    vi.resetModules();

    await expect(import('@/lib/env')).resolves.toHaveProperty('env');
  });

  it('allows missing CLERK_WEBHOOK_SIGNING_SECRET when not on Vercel production deploys', async () => {
    process.env.DATABASE_URL =
      'postgresql://postgres:postgres@localhost:5432/db';
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000';

    process.env.STRIPE_SECRET_KEY = 'sk_test_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = 'pk_test_dummy';
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY = 'price_dummy_monthly';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL = 'price_dummy_annual';

    process.env.NEXT_PUBLIC_SKIP_CLERK = 'false';
    process.env.CLERK_SECRET_KEY = 'sk_test_clerk_dummy';
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = 'pk_test_clerk_dummy';
    delete process.env.CLERK_WEBHOOK_SIGNING_SECRET;
    delete process.env.VERCEL_ENV;

    vi.resetModules();

    await expect(import('@/lib/env')).resolves.toHaveProperty('env');
  });

  it('allows missing CLERK_WEBHOOK_SIGNING_SECRET when VERCEL_ENV is not production', async () => {
    process.env.VERCEL_ENV = 'preview';
    process.env.CONSENT_STATE_SECRET = CONSENT_SECRET;

    process.env.DATABASE_URL =
      'postgresql://postgres:postgres@localhost:5432/db';
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000';

    process.env.STRIPE_SECRET_KEY = 'sk_test_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = 'pk_test_dummy';
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY = 'price_dummy_monthly';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL = 'price_dummy_annual';

    process.env.NEXT_PUBLIC_SKIP_CLERK = 'false';
    process.env.CLERK_SECRET_KEY = 'sk_test_clerk_dummy';
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = 'pk_test_clerk_dummy';
    delete process.env.CLERK_WEBHOOK_SIGNING_SECRET;

    process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY = ACTION_KEY;

    vi.resetModules();

    await expect(import('@/lib/env')).resolves.toHaveProperty('env');
  });

  it('allows missing CRON_SECRET on Vercel production (validated at route level, not startup)', async () => {
    process.env.VERCEL_ENV = 'production';
    process.env.CONSENT_STATE_SECRET = CONSENT_SECRET;

    process.env.DATABASE_URL =
      'postgresql://postgres:postgres@localhost:5432/db';
    process.env.NEXT_PUBLIC_APP_URL = PUBLIC_SITE_ORIGIN;

    process.env.STRIPE_SECRET_KEY = 'sk_test_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = 'pk_test_dummy';
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY = 'price_dummy_monthly';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL = 'price_dummy_annual';

    process.env.NEXT_PUBLIC_SKIP_CLERK = 'false';
    process.env.CLERK_SECRET_KEY = 'sk_test_clerk_dummy';
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = 'pk_test_clerk_dummy';
    process.env.CLERK_WEBHOOK_SIGNING_SECRET = 'whsec_clerk_dummy';
    process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY = ACTION_KEY;
    delete process.env.CRON_SECRET;

    vi.resetModules();

    await expect(import('@/lib/env')).resolves.toHaveProperty('env');
  });

  it('requires CLERK_WEBHOOK_SIGNING_SECRET on Vercel production deploys when Clerk is enabled', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    process.env.DATABASE_URL =
      'postgresql://postgres:postgres@localhost:5432/db';
    process.env.NEXT_PUBLIC_APP_URL = PUBLIC_SITE_ORIGIN;

    process.env.STRIPE_SECRET_KEY = 'sk_test_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = 'pk_test_dummy';
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY = 'price_dummy_monthly';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL = 'price_dummy_annual';

    process.env.VERCEL_ENV = 'production';
    process.env.CONSENT_STATE_SECRET = CONSENT_SECRET;
    process.env.NEXT_PUBLIC_SKIP_CLERK = 'false';
    process.env.CLERK_SECRET_KEY = 'sk_test_clerk_dummy';
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = 'pk_test_clerk_dummy';
    delete process.env.CLERK_WEBHOOK_SIGNING_SECRET;

    vi.resetModules();

    await expect(import('@/lib/env')).rejects.toThrow(
      'Invalid environment variables',
    );
  });

  it('requires Clerk keys when NEXT_PUBLIC_SKIP_CLERK is not true', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    process.env.DATABASE_URL =
      'postgresql://postgres:postgres@localhost:5432/db';
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000';

    process.env.STRIPE_SECRET_KEY = 'sk_test_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = 'pk_test_dummy';
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY = 'price_dummy_monthly';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL = 'price_dummy_annual';

    process.env.NEXT_PUBLIC_SKIP_CLERK = 'false';
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    delete process.env.VERCEL_ENV;

    vi.resetModules();

    await expect(import('@/lib/env')).rejects.toThrow(
      'Invalid environment variables',
    );
  });

  it('rejects Clerk keys with mismatched environments (pk_test vs sk_live)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    process.env.DATABASE_URL =
      'postgresql://postgres:postgres@localhost:5432/db';
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000';

    process.env.STRIPE_SECRET_KEY = 'sk_test_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = 'pk_test_dummy';
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY = 'price_dummy_monthly';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL = 'price_dummy_annual';

    process.env.NEXT_PUBLIC_SKIP_CLERK = 'false';
    process.env.CLERK_SECRET_KEY = 'sk_live_dummy';
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = 'pk_test_dummy';
    delete process.env.VERCEL_ENV;

    vi.resetModules();

    await expect(import('@/lib/env')).rejects.toThrow(
      'Invalid environment variables',
    );
  });

  // DEBT-526: a real key decodes to a host ending in `$`, which the instance
  // decoder refused, so its comparison never ran and only suggested a
  // protection. Pairing is checked in Clerk's Dashboard
  // (docs/architecture/environments.md, "Clerk key pairing rule").
  it('carries no Clerk instance decoder, which no real key could pass', () => {
    expect(readFileSync('lib/env.ts', 'utf8')).not.toMatch(
      /\b(decodeBase64Utf8|getClerkInstanceSlug)\b/,
    );
  });

  // DEBT-526: a real publishable key encodes its instance's host with a
  // trailing `$`. Startup must accept a pair encoded as Clerk issues them.
  it('accepts a Clerk key pair encoded as Clerk issues them', async () => {
    process.env.DATABASE_URL =
      'postgresql://postgres:postgres@localhost:5432/db';
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000';

    process.env.STRIPE_SECRET_KEY = 'sk_test_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = 'pk_test_dummy';
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY = 'price_dummy_monthly';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL = 'price_dummy_annual';

    process.env.NEXT_PUBLIC_SKIP_CLERK = 'false';
    const publishableKey = `pk_test_${Buffer.from(
      'example-mole-12.clerk.accounts.dev$',
    ).toString('base64')}`;
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = publishableKey;
    process.env.CLERK_SECRET_KEY = 'sk_test_example0secret0value';
    delete process.env.VERCEL_ENV;

    vi.resetModules();

    const { env } = await import('@/lib/env');
    expect(env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY).toBe(publishableKey);
  });

  // BUG-319: without a stable key, every build changes the server-action
  // IDs, and a page loaded before a deploy can no longer subscribe. A Vercel
  // build without it must fail rather than ship that silently.
  function setValidVercelEnv(vercelEnv: 'production' | 'preview') {
    process.env.DATABASE_URL =
      'postgresql://postgres:postgres@localhost:5432/db';
    process.env.NEXT_PUBLIC_APP_URL =
      vercelEnv === 'production' ? PUBLIC_SITE_ORIGIN : 'http://localhost:3000';
    process.env.STRIPE_SECRET_KEY = 'sk_test_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = 'pk_test_dummy';
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_dummy';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_MONTHLY = 'price_dummy_monthly';
    process.env.NEXT_PUBLIC_STRIPE_PRICE_ID_ANNUAL = 'price_dummy_annual';
    process.env.NEXT_PUBLIC_SKIP_CLERK = 'false';
    process.env.CLERK_SECRET_KEY = 'sk_test_clerk_dummy';
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = 'pk_test_clerk_dummy';
    process.env.CLERK_WEBHOOK_SIGNING_SECRET = 'whsec_clerk_dummy';
    process.env.VERCEL_ENV = vercelEnv;
    process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY = ACTION_KEY;
    process.env.CONSENT_STATE_SECRET = CONSENT_SECRET;
  }

  // DEBT-526: Stripe's return URLs and renewal-notice links are built on
  // NEXT_PUBLIC_APP_URL, and metadata and the sitemap on PUBLIC_SITE_ORIGIN.
  // In production nothing else ties the two, and a wrong app URL would send
  // buyers and notice readers to another host (BUG-080 sent a return to
  // localhost).
  it('refuses a Vercel production app URL off the public site origin', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    setValidVercelEnv('production');
    process.env.NEXT_PUBLIC_APP_URL =
      'https://naltrexone-university.vercel.app';
    vi.resetModules();

    await expect(import('@/lib/env')).rejects.toThrow(
      'Invalid environment variables',
    );
    expect(errorSpy.mock.calls[0]?.[1]).toEqual({
      NEXT_PUBLIC_APP_URL: [`Must have the origin ${PUBLIC_SITE_ORIGIN}`],
    });
  });

  it('accepts a Vercel production app URL on the public site origin, with a trailing slash too', async () => {
    setValidVercelEnv('production');
    process.env.NEXT_PUBLIC_APP_URL = `${PUBLIC_SITE_ORIGIN}/`;
    vi.resetModules();

    await expect(import('@/lib/env')).resolves.toHaveProperty('env');
  });

  it('leaves a Vercel preview app URL to the preview', async () => {
    setValidVercelEnv('preview');
    process.env.NEXT_PUBLIC_APP_URL =
      'https://naltrexone-university.vercel.app';
    vi.resetModules();

    await expect(import('@/lib/env')).resolves.toHaveProperty('env');
  });

  it.each(['production', 'preview'] as const)(
    'requires NEXT_SERVER_ACTIONS_ENCRYPTION_KEY on a Vercel %s build',
    async (vercelEnv) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      setValidVercelEnv(vercelEnv);
      delete process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY;
      vi.resetModules();

      await expect(import('@/lib/env')).rejects.toThrow(
        'Invalid environment variables',
      );
    },
  );

  it.each(['production', 'preview'] as const)(
    'accepts a Vercel %s build that sets NEXT_SERVER_ACTIONS_ENCRYPTION_KEY',
    async (vercelEnv) => {
      setValidVercelEnv(vercelEnv);
      process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY = ACTION_KEY;
      vi.resetModules();

      await expect(import('@/lib/env')).resolves.toHaveProperty('env');
    },
  );

  // DEBT-502 item 6: "Add a card" signs the trial's consent state with this
  // secret and the setup webhook checks it, so a Vercel build without it
  // fails rather than ship a card form that always errors.
  it.each(['production', 'preview'] as const)(
    'requires CONSENT_STATE_SECRET on a Vercel %s build',
    async (vercelEnv) => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      setValidVercelEnv(vercelEnv);
      delete process.env.CONSENT_STATE_SECRET;
      vi.resetModules();

      await expect(import('@/lib/env')).rejects.toThrow(
        'Invalid environment variables',
      );
      expect(errorSpy.mock.calls[0]?.[1]).toEqual({
        CONSENT_STATE_SECRET: ['Required'],
      });
    },
  );

  it('does not require CONSENT_STATE_SECRET off Vercel', async () => {
    setValidVercelEnv('production');
    delete process.env.VERCEL_ENV;
    delete process.env.CONSENT_STATE_SECRET;
    vi.resetModules();

    await expect(import('@/lib/env')).resolves.toHaveProperty('env');
  });

  it('does not require NEXT_SERVER_ACTIONS_ENCRYPTION_KEY off Vercel', async () => {
    setValidVercelEnv('production');
    delete process.env.VERCEL_ENV;
    delete process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY;
    vi.resetModules();

    await expect(import('@/lib/env')).resolves.toHaveProperty('env');
  });

  it.each([
    ['not base64', 'not a key!'],
    ['the wrong length', Buffer.alloc(20, 7).toString('base64')],
    // Node's decoder skips the stray character and still yields 32 bytes;
    // the browser-style decoder Next uses rejects it.
    [
      'malformed but decodes to 32 bytes',
      `${ACTION_KEY.slice(0, 10)}!${ACTION_KEY.slice(10)}`,
    ],
    // The URL-safe alphabet: the right length, and Node decodes it to 32
    // bytes, but the browser-style decoder Next uses rejects it.
    ['URL-safe base64', `${Buffer.alloc(32, 251).toString('base64url')}=`],
  ])(
    'rejects a NEXT_SERVER_ACTIONS_ENCRYPTION_KEY that is %s',
    async (_, key) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      setValidVercelEnv('production');
      process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY = key;
      vi.resetModules();

      await expect(import('@/lib/env')).rejects.toThrow(
        'Invalid environment variables',
      );
    },
  );
});
