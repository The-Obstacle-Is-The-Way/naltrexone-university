import {
  PathnameContext,
  PathParamsContext,
  SearchParamsContext,
} from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { expect, test } from 'vitest';
import { render } from 'vitest-browser-react';
import { WebAnalytics } from '@/components/marketing/web-analytics';

// Vercel's Next.js component builds a view's `route` from the query string,
// and sends it without the filter: `/?jane@example.com` became
// `/[jane@example.com]`.
test('names a counted page by its path alone, whatever the query string holds', async () => {
  window.vaq = [];
  await render(
    <PathParamsContext.Provider value={{}}>
      <SearchParamsContext.Provider
        value={new URLSearchParams('jane@example.com')}
      >
        <PathnameContext.Provider value="/">
          <WebAnalytics />
        </PathnameContext.Provider>
      </SearchParamsContext.Provider>
    </PathParamsContext.Provider>,
  );

  await expect
    .poll(() => window.vaq?.filter(([name]) => name === 'pageview'))
    .toEqual([['pageview', { route: '/', path: '/' }]]);
});
