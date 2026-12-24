import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  cacheComponents: true,
  // DEBT-522: off until Next.js forces it on. On, route-shell prefetches can
  // need a server render because the root layout reads the nonce from headers().
  // The client reuses valid shells; accept this work when Next.js warns about false.
  partialPrefetching: false,
  // The rules and upgrade blocks that `next dev` adds to AGENTS.md together
  // exceed the byte budget in tests/agent-instructions.test.ts.
  agentRules: false,
  experimental: {
    // A security reminder can stop agent builds while pnpm's age gate still
    // blocks the fix. This also disables the terminal menu and DevTools notice.
    // Dependabot and the upstream advisory watch still report advisories.
    agentUpgrade: false,
  },
  // Playwright uses 127.0.0.1 by default while Next dev server initializes on
  // localhost; allow both to avoid cross-origin dev warnings and future blocks.
  allowedDevOrigins: ['127.0.0.1', 'localhost'],
  // Expose Vercel runtime environment to the browser bundle so client-side
  // Sentry config can tag preview deployments correctly.
  env: {
    NEXT_PUBLIC_VERCEL_ENV: process.env.VERCEL_ENV ?? '',
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          {
            // Requests name only the site they come from. The page's path and
            // query can hold a session or Checkout ID.
            key: 'Referrer-Policy',
            value: 'strict-origin',
          },
          {
            key: 'X-Frame-Options',
            value: 'DENY',
          },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=()',
          },
          {
            key: 'Strict-Transport-Security',
            value: 'max-age=31536000; includeSubDomains',
          },
        ],
      },
    ];
  },
};

export default nextConfig;
