'use client';

import { Analytics, type BeforeSendEvent } from '@vercel/analytics/react';
import { usePathname } from 'next/navigation';
import { ROUTES } from '@/lib/routes';

// The Privacy Policy names these four pages as the only ones counted, so the
// list and the policy change together. The match is exact: a page added later,
// or an address that carries an identifier in its path, is not counted.
const COUNTED_PATHS: ReadonlySet<string> = new Set([
  ROUTES.HOME,
  ROUTES.PRICING,
  ROUTES.PRIVACY,
  ROUTES.TERMS,
]);

/** Keeps views of the counted pages, without their query string or fragment. */
export function filterWebAnalyticsEvent(
  event: BeforeSendEvent,
): BeforeSendEvent | null {
  if (event.type !== 'pageview') return null;
  let url: URL;
  try {
    url = new URL(event.url);
  } catch {
    // An address that cannot be checked is not sent.
    return null;
  }
  if (!COUNTED_PATHS.has(url.pathname)) return null;
  return { ...event, url: `${url.origin}${url.pathname}` };
}

// Vercel's build sets these to give the script and its endpoint a path of
// their own for each deployment. Next.js inlines each only when it is named in
// full.
const OBSERVABILITY_BASE_PATH =
  process.env.NEXT_PUBLIC_VERCEL_OBSERVABILITY_BASEPATH;
const OBSERVABILITY_CONFIG =
  process.env.NEXT_PUBLIC_VERCEL_OBSERVABILITY_CLIENT_CONFIG;

/**
 * Vercel Web Analytics for the public pages. MarketingLayout renders it beside
 * its notice, so no page collects without telling the visitor, and the script
 * sends a view only while this is mounted.
 *
 * It uses the package's React component, not its Next.js one. That one builds
 * the view's `route` from the query string and sends it past the filter, so
 * `/?jane@example.com` was reported as `/[jane@example.com]`. These pages have
 * no path parameters, so the path is the route.
 */
export function WebAnalytics() {
  const pathname = usePathname();

  // `mode` is fixed so every environment loads the script from this site. By
  // default, development loads a debug build from another host.
  return (
    <Analytics
      beforeSend={filterWebAnalyticsEvent}
      framework="next"
      mode="production"
      path={pathname}
      route={pathname}
      {...(OBSERVABILITY_BASE_PATH && { basePath: OBSERVABILITY_BASE_PATH })}
      {...(OBSERVABILITY_CONFIG && { configString: OBSERVABILITY_CONFIG })}
    />
  );
}
