/**
 * DEBT-526: whether this code runs in Vercel's Production environment, the
 * one rule lib/env.ts and proxy.ts share. Only VERCEL_ENV says so: Vercel
 * sets it at build and at run time, and the build never inlines it. NODE_ENV
 * cannot: `next build` sets it to production for every build, Preview, CI and
 * local ones included, and inlines it into the bundles. lib/request-ip.ts
 * reads NODE_ENV on purpose, for a different question.
 */
export function isVercelProduction(): boolean {
  return process.env.VERCEL_ENV === 'production';
}
