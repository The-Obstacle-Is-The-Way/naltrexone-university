import { globSync } from 'node:fs';
import { createRouteMatcher } from '@clerk/nextjs/server';
import { normalizeAppPath } from 'next/dist/shared/lib/router/utils/app-paths';
import { NextRequest } from 'next/server';
import { expect, it } from 'vitest';
import { PUBLIC_ROUTE_PATTERNS } from '@/lib/public-routes';

const matchesLegalPage = createRouteMatcher(
  PUBLIC_ROUTE_PATTERNS.filter(
    (pattern) => pattern === '/privacy(.*)' || pattern === '/terms(.*)',
  ),
);

function matchedPaths(files: string[]) {
  return files
    .map((file) => normalizeAppPath(file.replace(/\.\w+$/, '')))
    .filter((path) =>
      matchesLegalPage(new NextRequest(`https://example.org${path}`)),
    )
    .sort();
}

it('exposes only the two legal pages through their public prefixes', () => {
  const files = globSync('**/{page,route}.{js,jsx,ts,tsx}', {
    cwd: 'app',
    exclude: ['**/_*/**'],
  });
  expect(matchedPaths(files)).toEqual(['/privacy', '/terms']);
});

it('detects a sibling page and a nested handler even inside route groups', () => {
  expect(
    matchedPaths([
      '(account)/privacy-settings/page.tsx',
      'terms/(tools)/export/route.ts',
      '(account)/settings/privacy/page.tsx',
    ]),
  ).toEqual(['/privacy-settings', '/terms/export']);
});
