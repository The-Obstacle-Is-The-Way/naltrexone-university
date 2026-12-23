import { expect, type Page, test } from '@playwright/test';

// The Privacy Policy says that only the four public pages are counted, without
// their query strings. Vercel serves the real script only on a deployment, and
// it ignores automated browsers, so these tests read what the app queues for it.
// Literal paths on purpose: the policy names them, and reading the constants the
// app reads would let a wrong one pass.

/** The addresses the app would send, after its own filter. */
async function sentPageViews(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const queue = window.vaq ?? [];
    const filter = queue.find(([name]) => name === 'beforeSend')?.[1];
    if (typeof filter !== 'function') return [];
    return queue
      .filter(([name]) => name === 'pageview')
      .map(([, view]) => {
        const path = Reflect.get(Object(view), 'path');
        const url = new URL(window.location.href);
        if (url.pathname !== path) {
          url.pathname = path;
          url.search = '';
        }
        return filter({ type: 'pageview', url: url.href })?.url;
      })
      .filter((url): url is string => typeof url === 'string')
      .map((url) => url.replace(window.location.origin, ''));
  });
}

test('counts a public page without its query string, and stops on sign-in', async ({
  page,
}) => {
  await page.goto('/pricing?plan=annual');
  await expect.poll(() => sentPageViews(page)).toEqual(['/pricing']);

  // A client-side navigation keeps the page's scripts running.
  await page
    .getByRole('navigation', { name: 'Footer product navigation' })
    .getByRole('link', { name: 'Sign in' })
    .click();
  await expect(page).toHaveURL(/\/sign-in/);
  const queuedPaths = await page.evaluate(() =>
    (window.vaq ?? [])
      .filter(([name]) => name === 'pageview')
      .map(([, view]) => Reflect.get(Object(view), 'path')),
  );
  expect(queuedPaths).toEqual(['/pricing']);
});

test('keeps the query string out of everything queued for a counted page', async ({
  page,
}) => {
  await page.goto('/?jane@example.com');
  await expect.poll(() => sentPageViews(page)).toEqual(['/']);
  expect(await page.evaluate(() => JSON.stringify(window.vaq))).not.toContain(
    'jane',
  );
});

test('does not load the analytics script on a page that is not counted', async ({
  page,
}) => {
  await page.goto('/sign-in');
  await page.waitForFunction(
    () => Reflect.get(window, 'Clerk')?.loaded === true,
  );
  expect(await page.evaluate(() => window.vaq)).toBeUndefined();
  await expect(page.locator('script[data-sdkn]')).toHaveCount(0);
});

test('same-origin requests name the site, not the page or its query', async ({
  page,
}) => {
  await page.goto('/pricing?plan=annual');
  const request = page.waitForRequest('**/api/health');
  await page.evaluate(() => fetch('/api/health'));
  expect(await (await request).headerValue('referer')).toBe(
    `${new URL(page.url()).origin}/`,
  );
});
