import type { BeforeSendEvent } from '@vercel/analytics/react';
import { describe, expect, it } from 'vitest';
import { filterWebAnalyticsEvent } from '@/components/marketing/web-analytics';
import { ROUTES } from '@/lib/routes';

const ORIGIN = 'https://addictionboards.com';

function pageview(url: string): BeforeSendEvent {
  return { type: 'pageview', url };
}

describe('filterWebAnalyticsEvent', () => {
  it.each([ROUTES.HOME, ROUTES.PRICING, ROUTES.PRIVACY, ROUTES.TERMS])(
    'counts a view of %s',
    (path) => {
      expect(filterWebAnalyticsEvent(pageview(`${ORIGIN}${path}`))).toEqual({
        type: 'pageview',
        url: `${ORIGIN}${path}`,
      });
    },
  );

  it('removes the query string and fragment from a counted address', () => {
    expect(
      filterWebAnalyticsEvent(
        pageview(`${ORIGIN}/pricing?plan=annual&email=a%40b.test#features`),
      ),
    ).toEqual({ type: 'pageview', url: `${ORIGIN}/pricing` });
  });

  it.each([
    '/checkout/success?session_id=cs_test_123',
    '/app/dashboard',
    '/app/practice/11111111-1111-4111-8111-111111111111',
    '/app/questions/some-slug?sessionId=1&attemptId=2',
    '/sign-in',
    '/sign-up?redirect_url=%2Fpricing',
    '/api/health',
    '/pricing/',
    '/pricing-lookalike',
    '/privacy/archive',
    '/a-page-added-later',
  ])(
    'sends nothing for %s',
    {
      meta: {
        ruleProof: {
          file: 'components/marketing/web-analytics.test.ts',
          title: 'sends nothing for %s',
        },
      },
    },
    (path) => {
      expect(filterWebAnalyticsEvent(pageview(`${ORIGIN}${path}`))).toBeNull();
    },
  );

  it('sends nothing for an address it cannot read', () => {
    expect(filterWebAnalyticsEvent(pageview('not a url'))).toBeNull();
  });

  it('sends no custom events, even from a counted page', () => {
    expect(
      filterWebAnalyticsEvent({ type: 'event', url: `${ORIGIN}/pricing` }),
    ).toBeNull();
  });
});
