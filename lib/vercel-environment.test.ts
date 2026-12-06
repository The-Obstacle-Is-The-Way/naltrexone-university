import { afterEach, describe, expect, it, vi } from 'vitest';
import { isVercelProduction } from './vercel-environment';

// DEBT-526: one production rule for the Clerk bypass guards in lib/env.ts
// and proxy.ts, which once disagreed off Vercel.
describe('isVercelProduction', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('is true on a Vercel Production deployment', () => {
    vi.stubEnv('VERCEL_ENV', 'production');

    expect(isVercelProduction()).toBe(true);
  });

  it('is false on a Vercel Preview deployment, a production build too', () => {
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('NODE_ENV', 'production');

    expect(isVercelProduction()).toBe(false);
  });

  // `next build` sets NODE_ENV to production for every build, local and CI
  // ones included, so it cannot say where the code runs.
  it('is false off Vercel, even in a production build', () => {
    vi.stubEnv('VERCEL_ENV', undefined);
    vi.stubEnv('NODE_ENV', 'production');

    expect(isVercelProduction()).toBe(false);
  });
});
