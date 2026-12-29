import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  CHECKOUT_DISCLOSURE_REGISTRY,
  DATED_TRIAL_DISCLOSURE_REGISTRY,
  resolveCheckoutDisclosure,
} from './checkout-disclosures';
import { createCheckoutRenewalTerms } from './pricing-data';

const sha256 = (text: string) =>
  createHash('sha256').update(text, 'utf8').digest('hex');

// DEBT-414 F15: registered consent texts are evidence and never change.
const PINNED_SHA256: Record<string, Record<string, string>> = {
  '2026-08-05': {
    'monthly/trial':
      '689db514ae55024b4e29aad2f064f18271313dd77023c1286d9a4c55d5c573fd',
    'monthly/standard':
      '07bbf0dbd416f7975a949ff5d6f4e506cb75346442e87d8a0054bc5c033fe79c',
    'annual/trial':
      '92d883ba186c1516f5b48e14d967190c71bf8ad1fe320f66f6d8eb86c65173b4',
    'annual/standard':
      '38bc170ac1485673e992b2c6f8266e14d2f5554f5b26be5b3e8881702046c1af',
  },
  '2026-09-28.2': {
    'monthly/trial':
      'b8fef087e0ead28a82967a88a27c432ef71cff8d9b808aad1da85b30d1204166',
    'monthly/standard':
      '44b352394224321d9a51d65556a005ce515b19265db7e37f8a6520512e87df7c',
    'annual/trial':
      'e33516447aacbc27de5c475863c6aa169a6e4ecac58507bb7cea82d0b00a59a2',
    'annual/standard':
      'bbe67c70c87c7d6d4e7994ec3ecdf6fb14809eb2628207a3838cf2254a765add',
  },
  '2026-09-28': {
    'monthly/trial':
      'bc08681b7842244856f23b63b2646dd06a8033d5f07e1ce252cb533fe95f0bd6',
    'monthly/standard':
      'f81cc5013a81061efbf31c2335cdbc205ebcbcd0db9e7a71adb381f4fc0fe8ae',
    'annual/trial':
      'b64a1a65390ef264bdaa744bc9253597b431804a3fbfbd21eb24897ec7df623b',
    'annual/standard':
      'adef3ab5abb885438dcd4ef7f0d87ae4899d8b5755719656726a5724573cd88a',
  },
  '2026-09-16': {
    'monthly/trial':
      '74cbc34b184c2652a3d693dc19516f86de80a16d0dbf8a426bbf0c07371df632',
    'monthly/standard':
      'ddf078ac20842af82e3e9dec9034856a7fb8a701a44dc99baf35b2365aa98da8',
    'annual/trial':
      '7b8fa40e22feb4a5cb17794a0af904d1f1ce8864533dcfd313cb3b402517b72e',
    'annual/standard':
      '9c748034f93710de59e05441da01a2fca1f6dd7e1e7d672849ef6ea2b2b1c54b',
  },
};

// Keep the terms sold with each version alongside its template hashes. A
// late completion must still resolve after the live offer changes.
const PINNED_DATED_TRIALS = {
  '2026-12-24': {
    amountCents: { monthly: 2900, annual: 19900 },
    termsVersion: '2026-08-09',
    termsHash:
      'b3359b6ae63ba92bd24c7a099deaa366ba6f2a0fa5562611a30672cdb87e450f',
    cancellationMethod:
      'Billing page in the app or support@addictionboards.com',
    monthly: '62f12708cea6bf991f56fbcf7ebb18b89edd6736c2a1ab616d4b2cc9a040bcf9',
    annual: '5101ff86928f8965405f126be2bc749e61890070a508b2bc7cfdb1814d3c3a0a',
  },
};

const RENDERED_TRIAL_ENDS: ReadonlyArray<
  [instant: string, text: string, monthlySha256: string, annualSha256: string]
> = [
  [
    '2027-01-02T21:15:00.000Z',
    'January 2, 2027 at 9:15 PM UTC (4:15 PM EST, 1:15 PM PST)',
    'ea7a0e81a4c0123c6d5ea6b577e7904349fa9e6e05e6ba76d070215b0a78ccfc',
    'c963f57165d1dfb0d31a3b6ab65e6c471235269ab41821c07f84b9535f122654',
  ],
  [
    '2027-07-04T16:01:00.000Z',
    'July 4, 2027 at 4:01 PM UTC (12:01 PM EDT, 9:01 AM PDT)',
    'ee6635d5a50986a77a3c0bffa4b4e79a7f849e828cc36b00d15f6dc3270e4179',
    'de29c7b7339de66d7f0fc138bd5ca0a5cd67b4c968d313d84f7e900c19d5b319',
  ],
  [
    '2027-01-01T00:01:00.000Z',
    'January 1, 2027 at 12:01 AM UTC (December 31, 2026 at 7:01 PM EST, December 31, 2026 at 4:01 PM PST)',
    'a13103b02dfeea1672f1a496bef5170cda7ddc8938f744908d82d78a014c1469',
    '5aad284cd4619a6f1d174406a4cc5981f65a4f840abf697d8f601067b2e8bf4a',
  ],
  [
    '2027-03-14T06:59:00.000Z',
    'March 14, 2027 at 6:59 AM UTC (1:59 AM EST, March 13 at 10:59 PM PST)',
    'a8a517e68043126651a1676b67d85260c9f74903b41ee6add85157b0996a11ec',
    'fd6edcf8aeec758476f311e22dc4e1b551ad2b0d53395b09b012fa5e6e90e02b',
  ],
  [
    '2027-03-14T07:01:00.000Z',
    'March 14, 2027 at 7:01 AM UTC (3:01 AM EDT, March 13 at 11:01 PM PST)',
    '5d23b63f0e6d28ab7972c9baec360ffb8dc25fb42c94076a761216cae592869a',
    '23332eec7e13f0a04380a5a683a1adb82e246de7a9a80e483569db3c462558e5',
  ],
  [
    '2027-11-07T05:30:00.000Z',
    'November 7, 2027 at 5:30 AM UTC (1:30 AM EDT, November 6 at 10:30 PM PDT)',
    '22a933eafae7ec3cfeeea06f7c1d2c154363b5cc0dd71d8aa0a54f6f3e8ac998',
    '9a2e0076f7f09a1bf639f29299179994a02fbe59c3c45ec2a8286cd24d60f227',
  ],
  [
    '2027-11-07T06:30:00.000Z',
    'November 7, 2027 at 6:30 AM UTC (1:30 AM EST, November 6 at 11:30 PM PDT)',
    '4807a9a96d60e6bbc37dd9994ddacacf6dc75d3444bf1071fd2e88998024e26d',
    'ddd4f5ce8bb24d0454fad2e6ae8857d59c3c17890db05ec72de52240228b1678',
  ],
];

// Historical values independent of today's pricing and Terms.
const soldMonthly = {
  amountCents: 2900,
  termsVersion: '2026-08-09',
  termsHash: 'b3359b6ae63ba92bd24c7a099deaa366ba6f2a0fa5562611a30672cdb87e450f',
  cancellationMethod: 'Billing page in the app or support@addictionboards.com',
};
const augustTerms = [
  {
    termsVersion: '2026-08-05',
    termsHash:
      'e6914e723d963b5342dee652c342fb1f748fa5fcfa8067c8d5cf79248c732eb8',
  },
  {
    termsVersion: '2026-08-08',
    termsHash:
      '58242b58d7e680e8e3211043bc3174b97327d8a091bd61c02a6366b1cb6121da',
  },
  { termsVersion: soldMonthly.termsVersion, termsHash: soldMonthly.termsHash },
];

describe('historical Checkout terms', () => {
  it.each(augustTerms)(
    'matches the August inline disclosure only to the hash of Terms $termsVersion',
    (pair) => {
      const offer = {
        plan: 'monthly',
        variant: 'standard',
        disclosureVersion: '2026-08-05',
        inline: true,
      } as const;
      for (const { termsHash } of augustTerms) {
        const text = resolveCheckoutDisclosure({
          ...offer,
          terms: { ...soldMonthly, ...pair, termsHash },
        });
        if (termsHash === pair.termsHash) {
          expect(text).toBe(
            CHECKOUT_DISCLOSURE_REGISTRY['2026-08-05']?.monthly.standard,
          );
        } else {
          expect(text).toBeNull();
        }
      }
    },
  );

  for (const disclosureVersion of Object.keys(PINNED_SHA256)) {
    for (const variant of ['standard', 'undated_trial'] as const) {
      it.each(['monthly', 'annual'] as const)(
        'requires the %s amount, Terms and cancellation method for ' +
          disclosureVersion +
          ' ' +
          variant,
        (plan) => {
          const terms = {
            ...soldMonthly,
            amountCents: plan === 'annual' ? 19900 : 2900,
          };
          const offer = { plan, variant, disclosureVersion };
          const registered =
            CHECKOUT_DISCLOSURE_REGISTRY[disclosureVersion]?.[plan];
          const expected =
            variant === 'standard' ? registered?.standard : registered?.trial;
          expect(resolveCheckoutDisclosure({ ...offer, terms })).toBe(expected);
          // The August 5 and September 16 offers could travel verbatim.
          // Every later offer exceeded Stripe's metadata limit.
          const allowsInline =
            disclosureVersion === '2026-08-05' ||
            disclosureVersion === '2026-09-16';
          expect(
            resolveCheckoutDisclosure({ ...offer, terms, inline: true }),
          ).toBe(allowsInline ? expected : null);
          for (const changed of [
            { amountCents: plan === 'annual' ? 2900 : 19900 },
            { termsVersion: 'constructor' },
            { termsHash: 'a'.repeat(64) },
            { cancellationMethod: 'Call support' },
            ...(disclosureVersion === '2026-08-05'
              ? []
              : augustTerms.slice(0, 2)),
          ]) {
            expect(
              resolveCheckoutDisclosure({
                ...offer,
                terms: { ...terms, ...changed },
              }),
            ).toBeNull();
          }
        },
      );
    }
  }
});

describe('checkout disclosure registry', () => {
  it('never changes a registered text', () => {
    const actual = Object.fromEntries(
      Object.entries(CHECKOUT_DISCLOSURE_REGISTRY).map(([version, plans]) => [
        version,
        Object.fromEntries(
          Object.entries(plans).flatMap(([plan, variants]) =>
            Object.entries(variants).map(([variant, text]) => [
              `${plan}/${variant}`,
              sha256(text),
            ]),
          ),
        ),
      ]),
    );

    expect(actual).toEqual(PINNED_SHA256);
  });

  it('never changes a registered dated trial template or its terms', () => {
    expect(
      Object.fromEntries(
        Object.entries(DATED_TRIAL_DISCLOSURE_REGISTRY).map(
          ([version, plans]) => [
            version,
            {
              ...plans,
              monthly: sha256(plans.monthly),
              annual: sha256(plans.annual),
            },
          ],
        ),
      ),
    ).toEqual(PINNED_DATED_TRIALS);
  });

  // The webhook rebuilds the text a buyer saw days or a deploy ago, so the
  // date's own rendering is evidence too: in winter, in summer, on both sides
  // of a clock change, and across a year or a local date.
  it.each(RENDERED_TRIAL_ENDS)(
    'renders the trial end %s as %s, to the byte',
    (instant, text, monthlySha256, annualSha256) => {
      const trialEndsAt = new Date(instant);
      const disclosureVersion = '2026-12-24';
      const sold = PINNED_DATED_TRIALS[disclosureVersion];
      const [monthly, annual] = (['monthly', 'annual'] as const).map(
        (plan) =>
          resolveCheckoutDisclosure({
            disclosureVersion,
            plan,
            variant: 'dated_trial',
            trialEndsAt,
            terms: {
              amountCents: sold.amountCents[plan],
              termsVersion: sold.termsVersion,
              termsHash: sold.termsHash,
              cancellationMethod: sold.cancellationMethod,
            },
          }) ?? '',
      );

      // The trial ends, the paid service starts and cancelling stops being
      // free at one instant, stated each time.
      expect(monthly?.split(text)).toHaveLength(4);
      expect(annual?.split(text)).toHaveLength(4);
      expect([sha256(monthly ?? ''), sha256(annual ?? '')]).toEqual([
        monthlySha256,
        annualSha256,
      ]);
    },
  );

  it.each(['monthly', 'annual'] as const)(
    'registers the live %s consent texts under their current versions',
    (plan) => {
      const trialEndsAt = new Date('2027-01-02T21:15:00.000Z');
      const trial = createCheckoutRenewalTerms(plan, trialEndsAt);
      const standard = createCheckoutRenewalTerms(plan, null);

      expect(
        resolveCheckoutDisclosure({
          disclosureVersion: trial.disclosureVersion,
          plan,
          variant: 'dated_trial',
          trialEndsAt,
          terms: trial,
        }),
      ).toBe(trial.disclosureSnapshot);
      expect(
        resolveCheckoutDisclosure({
          disclosureVersion: standard.disclosureVersion,
          plan,
          variant: 'standard',
          terms: standard,
        }),
      ).toBe(standard.disclosureSnapshot);
    },
  );

  it.each([
    '1999-01-01',
    // Not an inherited object key either.
    'constructor',
  ])('resolves nothing for the unregistered version %s', (version) => {
    expect(
      resolveCheckoutDisclosure({
        disclosureVersion: version,
        plan: 'monthly',
        variant: 'standard',
        terms: soldMonthly,
      }),
    ).toBeNull();
    expect(
      resolveCheckoutDisclosure({
        disclosureVersion: version,
        plan: 'monthly',
        variant: 'dated_trial',
        trialEndsAt: new Date('2027-01-02T21:15:00.000Z'),
        terms: createCheckoutRenewalTerms(
          'monthly',
          new Date('2027-01-02T21:15:00.000Z'),
        ),
      }),
    ).toBeNull();
  });

  // A dated trial's text is only ever a dated one, and the reverse, so
  // evidence that lost its date cannot fall back to a text without one.
  it('never resolves a dated trial and an undated text for each other', () => {
    expect(
      resolveCheckoutDisclosure({
        disclosureVersion: '2026-09-28.2',
        plan: 'monthly',
        variant: 'dated_trial',
        trialEndsAt: new Date('2027-01-02T21:15:00.000Z'),
        terms: createCheckoutRenewalTerms(
          'monthly',
          new Date('2027-01-02T21:15:00.000Z'),
        ),
      }),
    ).toBeNull();
    for (const variant of ['standard', 'undated_trial'] as const) {
      expect(
        resolveCheckoutDisclosure({
          disclosureVersion: '2026-12-24',
          plan: 'monthly',
          variant,
          terms: soldMonthly,
        }),
      ).toBeNull();
    }
  });

  it('still resolves an undated trial opened before trials had dates', () => {
    expect(
      resolveCheckoutDisclosure({
        disclosureVersion: '2026-09-28.2',
        plan: 'monthly',
        variant: 'undated_trial',
        terms: soldMonthly,
      }),
    ).toBe(CHECKOUT_DISCLOSURE_REGISTRY['2026-09-28.2']?.monthly.trial);
  });
});
