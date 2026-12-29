import { readFileSync } from 'node:fs';
import { globSync } from 'tinyglobby';
import { expect, it } from 'vitest';

// The published documents and registered disclosures are literal evidence.
// The rest of the app must read the offer, including client-side copy.
const literalSources = new Set([
  'src/domain/value-objects/commercial-offer.ts',
  'app/(marketing)/terms/terms-content.ts',
  'app/(marketing)/privacy/privacy-content.ts',
  'lib/checkout-disclosures.ts',
]);

function repeatsOffer(source: string) {
  return (
    /support@addictionboards\.com/i.test(source) ||
    /\b\d+(?:-day free trial| full days free)\b/i.test(source) ||
    /\bGUARANTEED_TRIAL_MS\s*=\s*\d/.test(source) ||
    /\b(?:price|savings):\s*['"](?:Save )?\$\d|\bamountCents:\s*\d/.test(source)
  );
}

it.each([
  'Email support@addictionboards.com',
  'Start your 7-day free trial',
  'At least 9 full days free',
  'const GUARANTEED_TRIAL_MS = 7 * DAY_MS',
  "price: '$29'",
  "savings: 'Save $149 per year'",
  'amountCents: 19900',
])('detects a second offer literal in %s', (source) => {
  expect(repeatsOffer(source)).toBe(true);
});

it('keeps offer literals out of live copy and trial calculations', () => {
  const sources = globSync('{app,components,lib,src}/**/*.{ts,tsx}', {
    ignore: [
      '**/*.{spec,test,fixtures}.{ts,tsx}',
      '**/test-helpers/**',
      '**/*-test-helpers.{ts,tsx}',
    ],
  });
  expect(sources).toContain('lib/pricing-data.ts');
  expect(
    sources.filter(
      (file) =>
        !literalSources.has(file) && repeatsOffer(readFileSync(file, 'utf8')),
    ),
  ).toEqual([]);
});
