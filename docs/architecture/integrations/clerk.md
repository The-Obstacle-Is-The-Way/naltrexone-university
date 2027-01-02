# Clerk Vendor Documentation

**Package:** `@clerk/nextjs` (version: `package.json`)
**API Version:** chosen by `@clerk/backend` (`SUPPORTED_BAPI_VERSION`); not pinned in code
**Dashboard:** https://dashboard.clerk.com
**Docs:** https://clerk.com/docs
**Changelog:** https://clerk.com/changelog

**Upgrade history:** upgraded from v6 (Core 2) to v7 (Core 3) with the `@clerk/upgrade` CLI on 2026-03-28.
Clerk API-version tracking remains vendor-managed rather than pinned in local
runtime code.

---

## API Version

Clerk uses date-based API versioning. Specify via:
- Header: `Clerk-API-Version: <date>`
- Query param: `?__clerk_api_version=<date>`

The app sets neither. `@clerk/backend` sends the version it supports (`SUPPORTED_BAPI_VERSION` in its build), so a Clerk SDK upgrade can move it: read the SDK's changelog for API-version changes when upgrading.

**SDK release cycle:** ~6 months for major releases with potential breaking changes.

---

## Fields We Depend On

### User Object

| Field | Used In | Notes |
|-------|---------|-------|
| `id` | Auth gateway, user sync | Clerk user ID (`user_xxx`) |
| `primaryEmailAddressId` | Auth gateway | Matched against `emailAddresses[].id` to find primary email |
| `emailAddresses[]` | Auth gateway | Array of `{ id, emailAddress }` — fallback to `[0]` if no primary |
| `updatedAt` / `updated_at` | Auth gateway | Used as `observedAt` for user upsert staleness tracking |
| `publicMetadata` | Not used | Could store app-specific data |
| `privateMetadata` | Not used | Server-only metadata |

### Session Object

| Field | Used In | Notes |
|-------|---------|-------|
| `userId` | All auth checks (via `auth()`) | Current user ID |

---

## Auth Patterns

### Middleware (proxy.ts)

```typescript
// Simplified from proxy.ts: the checks run in this order, each can return
// early, and only the last one runs Clerk.
const isPublicRoute = createRouteMatcher(PUBLIC_ROUTE_PATTERNS);

async function proxy(request: NextRequest, event: NextFetchEvent) {
  const path = request.nextUrl.pathname;
  // The cron routes check CRON_SECRET themselves.
  if (CRON_ROUTE_PATHS.includes(path)) return NextResponse.next();
  // BUG-369: no other route takes an Authorization header.
  if (request.headers.has('authorization')) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (request.method === 'POST' && path === '/api/stripe/webhook') {
    return NextResponse.next({ headers: policyHeadersFor(request) });
  }
  if (PUBLIC_RESOURCE_PATHS.includes(path)) return NextResponse.next();
  // Then the NEXT_PUBLIC_SKIP_CLERK bypass, which production ignores, and
  // BUG-323's limiter, which can refuse the request.
  return clerkMiddleware(async (auth, request) => {
    if (!isPublicRoute(request)) await auth.protect();
  })(request, event);
}
```

**Public routes** are listed in `PUBLIC_ROUTE_PATTERNS` (`lib/public-routes.ts`), and every route outside them is protected. The public resources in `PUBLIC_RESOURCE_PATHS` (`security.txt`, `robots.txt`, the sitemap and the Open Graph image) skip Clerk entirely, and so do the two cron routes in `CRON_ROUTE_PATHS`, which check `CRON_SECRET` themselves. The exact Stripe webhook POST also skips Clerk. Its handler still rate limits and verifies the signature over the raw body. The proxy keeps the same report-only policy. Only the cron routes take an `Authorization` header: any other request that carries one, public resources included, gets a 401 before Clerk runs, since Clerk's middleware reads a token from that header and can spend its Backend API on it (BUG-369). Next runs the proxy for every address except its own files and an address with a file ending, such as `.png`. At an address that the proxy skips, Clerk cannot say who is signed in, so a page that asks fails. The `matcher` therefore names the folders whose pages take an address with any ending, and `tests/proxy-page-coverage.test.ts` fails when a new one is missing (BUG-418). `/checkout/success` is protected on purpose: Clerk restores the session after Stripe's redirect, and `session_id` must survive Clerk's sign-in and handshake redirects (DEBT-249).

### The Backend API Allowance Limiter

Clerk limits each production instance's Backend API calls ([system limits](https://clerk.com/docs/guides/how-clerk-works/system-limits)), and our calls share that allowance: provisioning a new user's row, checkout and trial card setup refreshing the email, BUG-284's stale-owner check, and Clerk's own refresh of an expired session. Two request shapes make Clerk's SDK spend a call before our code answers, and anyone can send them without an account (BUG-323):

- a request carrying a handshake value;
- a GET whose session token has expired but can be refreshed.

So on Clerk's production instance (a `pk_live_` key), the proxy counts those requests in `rate_limits` before Clerk runs, per address, per session and site-wide, and answers one over a limit with a 429 and `Retry-After`. A development instance handshakes every new browser session, which E2E, local work and Preview depend on, so it is not limited.

- **Where the detail lives.** The rules are in `lib/clerk-backend-call-limit.ts`, and the limits, with the reasons for their sizes, in `src/adapters/shared/rate-limits.ts`. The records index tracks DEBT-503’s site-wide cap and any changes to the three limits. The [owner checklist](../../business/README.md#decisions-that-can-lead-to-engineering-work) tracks the traffic review and sizing decision.
- **The trade-off.** The site-wide cap cannot tell a real request from a forged one, so while attackers keep it full, real counted requests are refused too, such as one from a returning visitor whose token has expired. Without it, an attack could spend the allowance, and sign-up, checkout, trial card setup and expired-session refreshes would fail.
- **It fails open.** If its database call fails, the limiter lets requests through uncounted, refresh cookies included, and raises `clerk_backend_call_limiter_failed`. The firewall's handshake rule ([Edge Rules](../security.md#edge-rules)) limits only handshake-nonce requests, so nothing of ours limits refreshes then.
- **Uncounted refreshes.** On the production instance, a GET the limiter did not count reaches Clerk without its refresh cookies, unless that copy fails, which raises `clerk_refresh_cookie_strip_failed` (BUG-375).
- **Alerts.** Each alert's threshold, what it cannot see and what to do are in [observability](../observability.md#operational-alerts).
- **Checked in production on 2026-11-11.** Production's `rate_limits` held 2 limiter rows from the previous 24 hours, so the limiter writes its counters there. One handshake request was sent just before the count, and none was taken before it, so the rows are not attributed to that request.

---

## Content Security Policy (CSP)

The app builds its policy in `lib/content-security-policy.ts`, and `proxy.ts` sets it, report-only, on Clerk's responses. Clerk's middleware is given no `contentSecurityPolicy` option.

**Why not Clerk's policy:**
- Clerk's strict mode admits only scripts that carry the request's nonce (`'strict-dynamic'`). The prerendered shells (Cache Components) cannot carry one, so every page view reported the site's own scripts, and the reports used up Sentry's error quota (BUG-378; DEBT-420 has the build experiment and the Next.js docs).
- Clerk's other mode allows any `https:` or `http:` script, so it would never report one.

**What it admits.** Every directive Clerk's strict mode sent is unchanged except `script-src`, which lists:
- `'self'`, and `'unsafe-inline'`, since Next.js bootstraps every page with inline scripts.
- Clerk's Frontend API, decoded from the publishable key. It serves Clerk JS and its UI bundle.
- `https://challenges.cloudflare.com`, for Clerk's bot protection, and `https://*.protect.clerk.com`, for its fraud protection. This is the list Clerk documents for a policy without nonces.
- `'unsafe-eval'` outside production builds, which Next.js needs in development, and the Vercel Toolbar's hosts on Preview.

It leaves out Stripe.js and Google Maps, which Clerk's defaults admit for its billing and address components. The site uses neither, and Google Maps serves JSONP, a known way around a host allowlist.

**Reports.** Ordinary documents send violations to Sentry's web project by `report-uri` and `report-to`. The browser sends these directly, bypassing the SDK's privacy filter. The proxy therefore omits both delivery directives and `Reporting-Endpoints` when the request URL or incoming referrer needs credential-query redaction, including encoded Clerk return URLs. It also sets `Referrer-Policy: no-referrer` on those responses, so a later document does not inherit the sensitive URL as its report's referrer. Unclassifiable or excessively nested encoding sends no native reports either (BUG-379). The source directives and SDK error reporting stay unchanged. The trial add-card return no longer includes the unused Checkout Session identifier; checkout success still needs it through sign-in and sync.

This is a document-navigation boundary, not a payload scrubber. Sensitive documents lose the native CSP tripwire for their entire lifetime, including subsequent client-side navigation. Checkout success's client-side dashboard redirect therefore remains unreported until a full document load. Conversely, adding a sensitive query to an already loaded reporting document through history or the router does not replace its CSP. Keep payment returns as full document navigations; review this boundary if a new flow puts credentials into a client-side URL.

The CSP E2E spec checks ordinary public and signed-in pages for unexpected violations and includes a foreign-script positive control. That control preserves the source directives but redirects reporting to an intercepted local legacy endpoint, proving the observer and browser evaluation without spending Sentry quota; it does not prove production Reporting API or Sentry delivery. A violation can concern a script, connection, frame or another directive. A newly required source belongs in the policy in the same change. Enforcing the policy remains a separate decision.

**The nonce.** Nothing issues one. `app/layout.tsx` still reads `x-nonce` through `headers()` and passes it to `<Providers nonce={nonce}>`, where it is undefined unless a client sends the header for its own render. Removing the read changes how every page renders; DEBT-522's trigger covers it.

**Stripe.** Billing redirects to Stripe-hosted pages and loads no Stripe.js, so `script-src` lists no Stripe host; Clerk's defaults keep Stripe in `connect-src` and `frame-src`. Adding Stripe.js, Elements or embedded Checkout means adding its hosts. Before any enforcing policy, check `form-action` against the billing redirects (DEBT-332).

### Server Components

```typescript
import { auth } from '@clerk/nextjs/server';

export default async function Page() {
  const { userId } = await auth();
  if (!userId) redirect('/sign-in');
}
```

### Client Components

We use Clerk's prebuilt components (`<SignIn />`, `<SignUp />`, `<UserButton />`) and do **not** use `useUser()`, `useAuth()`, or other Clerk client hooks directly. `SignIn` and `SignUp` are loaded via `next/dynamic(..., { ssr: false })`; `UserButton` is imported inside the async `AuthNav` server component and rendered there.

---

## REST API (Backend)

For server-side operations outside Next.js (e.g., E2E test seeding), use the Clerk REST API directly instead of `@clerk/nextjs/server`. This avoids the `server-only` import restriction.

**User lookup by email** (used in `tests/e2e/helpers/seed-test-user.ts`):
```typescript
const res = await fetch(
  `https://api.clerk.com/v1/users?email_address=${encodeURIComponent(email)}&limit=1`,
  { headers: { Authorization: `Bearer ${process.env.CLERK_SECRET_KEY}` } },
);
const [user] = await res.json();
// user.id = "user_xxx"
```

**Docs:** https://clerk.com/docs/reference/backend-api

**Note:** The `CLERK_SECRET_KEY` (`sk_test_*` / `sk_live_*`) works as a Bearer token for all Backend API endpoints.

---

## Webhooks We Handle

| Event | Handler | Purpose |
|-------|---------|---------|
| `user.updated` | `/api/webhooks/clerk` | Sync user data (email changes). Since DEBT-503 item 1, this is how a signed-in user's stored email stays current; checkout and trial card setup also refresh it. To recover a missed update, replay the event from the Clerk Dashboard. |
| `user.deleted` | `/api/webhooks/clerk` | Delete user data, then the Stripe customer, which cancels its subscriptions |

**Note:** We do NOT handle `user.created`. Users are created lazily on first authenticated request. After that, a request reads the row by Clerk ID with no Backend API call, unless it needs the current email: checkout and trial card setup still refresh it from Clerk (DEBT-503 item 1).

**Webhook endpoint:** `/api/webhooks/clerk`

The development instance's endpoint points at the `dev` preview alias, and its address ends in the preview's protection-bypass value ([environments](../environments.md#previews-need-a-vercel-login)). An endpoint is edited in a browser, on the Dashboard's Webhooks page: neither Clerk's CLI (checked at 4.4.0) nor its Backend API has a call that reads or edits one.

**Webhook secret:** `CLERK_WEBHOOK_SIGNING_SECRET` env var

**Signature verification:** Uses `@clerk/nextjs/webhooks` `verifyWebhook()` function.
Because `app/api/webhooks/clerk/route.ts` always calls `verifyWebhook()`, any environment that receives real Clerk webhook deliveries needs a real `CLERK_WEBHOOK_SIGNING_SECRET`, regardless of hosting platform. `lib/env.ts` only hard-fails a missing secret on Vercel production deploys; other environments may omit it only when webhook delivery is intentionally not exercised there.

---

## Breaking Changes to Watch

### Session Token V2 (Recent)

Clerk added support for session token version 2. If using custom JWT claims, verify they still work after SDK upgrades.

### Clerk JS Loads Unpinned From Clerk's CDN

The browser half of sign-in is not part of the app's build. `<ClerkProvider>` loads Clerk JS and its UI bundle from Clerk's servers at the latest 6.x and 1.x, because `NEXT_PUBLIC_CLERK_JS_VERSION` and `NEXT_PUBLIC_CLERK_UI_VERSION` are unset. A Clerk release therefore reaches every visitor without a deploy of the app.

**If sign-in breaks and the app was not deployed, check Clerk's recent releases first** (the changelog above, and the `@clerk/clerk-js` and `@clerk/ui` versions on npm, since Clerk releases the UI separately). Rolling back to a deployment on the same `@clerk/nextjs` major does not change the versions visitors load, because that major always asks for the latest release of one Clerk JS major and one UI major (`@clerk/nextjs` 7 asks for Clerk JS 6 and UI 1). Only a rollback across a `@clerk/nextjs` major changes it. On 2026-11-15 the owner chose to keep them floating (DEBT-521); a regression traced to a Clerk release with no deploy is the trigger to pin both. The lockfile holds only `@clerk/ui` (a direct dependency), so pin it to the last good release and pass its `ui` export to `ClerkProvider`; Clerk JS is not installed, so add `@clerk/clerk-js` at the last good release and set `NEXT_PUBLIC_CLERK_JS_VERSION` from it.

### SAML/SSO Changes

For sign-ins matching a SAML connection, API now returns `needs_first_factor` status instead of `needs_identifier`. Only affects enterprise SSO implementations (we don't use this).

---

## Environment Variables

| Variable | Purpose | Required |
|----------|---------|----------|
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Client-side auth | Yes unless `NEXT_PUBLIC_SKIP_CLERK=true` |
| `CLERK_SECRET_KEY` | Server-side auth + Backend API | Yes unless `NEXT_PUBLIC_SKIP_CLERK=true` |
| `CLERK_WEBHOOK_SIGNING_SECRET` | Webhook verification | Required in any environment where `/api/webhooks/clerk` receives Clerk webhooks |
| `NEXT_PUBLIC_SKIP_CLERK` | Local/CI bypass for Clerk middleware + provider validation | Optional; must be false/absent in production |

---

## Key Mismatch Warning

If you see "Clerk: The `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` does not match the key configured in your Clerk Dashboard", it means:
- Development keys used in production (or vice versa)
- Keys from different Clerk applications mixed

**Fix:** Ensure all Clerk env vars are from the same application and environment.

See: BUG-040

---

## Upgrade Checklist

When upgrading `@clerk/nextjs`:

- [ ] Read [changelog](https://clerk.com/changelog) for breaking changes
- [ ] Check [upgrade guides](https://clerk.com/docs/guides/development/upgrading/overview)
- [ ] Test sign-in/sign-up flows
- [ ] Test protected routes
- [ ] Test webhook delivery
- [ ] Update this doc with new version

---

## Sources

- [Clerk Versioning](https://clerk.com/docs/guides/development/upgrading/versioning)
- [Clerk Changelog](https://clerk.com/changelog)
- [Clerk Next.js Docs](https://clerk.com/docs/quickstarts/nextjs)
- [Available API Versions](https://clerk.com/docs/backend-requests/versioning/available-versions)
