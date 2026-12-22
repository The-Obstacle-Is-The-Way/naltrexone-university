# BUG-392: A Stale Session Cookie Puts a Returning Visitor Behind the Sign-In Limit

**Status:** Resolved — released in #1880; the table test proves the fix, and the 2026-12-22 production runs agree with it
**Priority:** P2
**Date:** 2026-12-14

---

## Summary

A browser can keep a production `__session` cookie and its refresh cookie after the session has ended on Clerk's side. Once both `__client_uat` cookies, the plain one and the instance's suffixed one, read `0`, Clerk treats the browser as signed out and calls nothing for its page requests. The sign-in check limiter (BUG-323) still counts every GET for a page from it as a call to Clerk's Backend API, at six a minute for the session. One page load with its link prefetches uses up the six, so the visitor then gets the 429 page, "Too many sign-in checks came from your network", on the pages they open next, `/sign-in` included.

Nothing found in the repository or in Clerk's server code clears the stale cookies. The state was still there 47 minutes later, after a reload, and is expected to last until the visitor signs in again or clears the site's cookies. No alert fires: one session over its own limit is logged, and is otherwise treated as the limit working.

This was found in one browser on 2026-12-14, in the production check after promotion #1852. The promotion changes neither `proxy.ts` nor the limiter, and the cookie was two weeks old.

## Evidence

**The browser.** Its last production session token dates from 2026-11-30. Read in the page at 17:03Z, after the refusals below, without printing any value:

- `__session`, unsuffixed: a three-segment token with a `sid`, issued 2026-11-30T15:34:00Z and expired 15:35:00Z. It names an issuer, read at 17:47Z.
- `__client_uat` and the suffixed `__client_uat`: both `0`. No suffixed `__session`.
- The refresh cookie is HttpOnly and was not read. It is inferred: `expiredSessions` counts only when a `__refresh_` cookie is present.

**What production logged.** Runtime logs last one hour. They were read at 17:04Z for 16:09Z onward, and the lines are in the pull request that filed this record.

- 17:02:16.822Z, `GET /pricing`, the page load: `clerk_backend_call_failed`, call `refresh`, with the Backend API's code `session_refresh_inactive_session`. Clerk tried once to refresh an ended session.
- 17:02:19.306Z to 17:02:45.573Z: 20 lines of `clerk_backend_call_refused`, all `limit: 'signed-in-session'`, on `GET` for `/pricing`, `/sign-in`, `/sign-up`, `/privacy`, `/terms`, `/` and `/app/dashboard`. The first eight came within one second, on `/pricing` and pages it links to, so they are read as the page's router requests and link prefetches.
- No second `clerk_backend_call_failed` line, and no other refusal in that window.

**What the browser showed.** `/pricing` loaded, signed out. `/sign-up`, opened from its trial link, then `/app/dashboard` and `/` each showed the 429 page.

**After a reload.** At 17:46:52Z the owner reloaded `/` in that browser.

- The document and its five router requests answered 200: six requests. Clerk's browser script loaded and reported no user. Read at 17:47Z, the page's cookies were as before: the same `__session`, and both `__client_uat` at `0`.
- At 17:49:05Z, eight GETs for `/privacy` from that page, the browser's first requests of that clock minute and all within one second, answered 200 six times, then 429 twice. Production logged two `clerk_backend_call_refused` lines, `signed-in-session`, at 17:49:06Z. Both `__client_uat` values read `0` again just after.
- From 17:39:20Z to 17:49:20Z production logged no `clerk_backend_call_failed` line. The twelve requests let through with these cookies drew no failed refresh, where the page load at 17:02:16Z did.

**Control.** At 17:06Z a new headless browser, holding no earlier cookies, ran Billing & Entitlement Section A against production: 98 requests to the app, none answered 4xx or 5xx, and the sign-up and sign-in forms rendered.

**Why Clerk makes no Backend API call in this state** (`@clerk/backend` 3.37.0, `dist/chunk-3OUNON3C.mjs`):

- Clerk parses the first cookie of each name and percent-decodes its value (lines 62–85, 255–279, 7070–7073). It derives the instance suffix from the publishable key (lines 720–723 and `@clerk/shared` 4.53.0, `dist/keys.mjs` lines 201–216).
- With both `__client_uat` cookies at `"0"`, `initCookieValues` reads a client time of 0 whichever set `usesSuffixedCookies` picks (lines 533–567, 653–657, 670–681). The browser's plain token names an issuer, so Clerk picks the suffixed cookies. There is no suffixed session.
- With no header token or handshake value, `authenticateRequestWithTokenInCookie` answers signed out with `session-token-and-uat-missing` in that browser. Even if it reads a session, it returns before verification or refresh (lines 7908–7922, 7988–8022). It can redirect an eligible GET to the Frontend API for a handshake, or it answers signed out for an ineligible request or a redirect loop (lines 7329–7355, 7813–7837).
- A handshake nonce can trigger a Backend API lookup first (lines 7383–7392, 7412–7417). A bearer token takes a separate path. The middleware sets `acceptsToken` to `"any"` (`@clerk/nextjs` 7.12.4, `dist/esm/server/clerkMiddleware.js` lines 130–133, 262–269). On a GET with the instance's refresh cookie, an expired session token in that header can trigger a refresh even with both client times at 0 (backend lines 8197–8199, 8213–8229, 8068–8078, 7649–7651, 7749–7757).

**Why the limiter counted it before #1872** (`lib/clerk-backend-call-limit.ts`):

- `expiredSessions` returns the plain `__session` when the request is a GET, a `__refresh_` cookie is present, `readsCurrentSuffixedSession` is false and the token has expired. With no suffixed session, as here, it never reaches the `__client_uat` values.
- On a request with no handshake value, `bucketsFor` counts a token that verifies against `CLERK_JWT_KEY` first in the `signed-in-session` bucket, `CLERK_BACKEND_CALL_SESSION_RATE_LIMIT`: 6 in a clock minute. A refused request counts too.
- `lib/clerk-backend-call-limit-sdk.test.ts` runs this cookie shape against Clerk's SDK. Before #1872 the table checked only that no Backend API call went uncounted for this shape. It allowed the limiter to count a request that made no call.

**Not established.**

- Which cookies the browser held during the 17:02Z refusals: they were read at 17:03Z. The 17:49Z test does not depend on it.
- What left the browser in this state, and which token Clerk read on the first request; a suffixed session since removed is possible. A handshake after the failed refresh would explain both `__client_uat` values, but its cookie directives come from Clerk's Frontend API and are not in the installed source. Clerk's browser script was not examined; one load of it left the cookies as they were.
- How many visitors reach it. If an ended session ordinarily leaves this shape, every returning visitor whose session lapsed does. One way to learn: sign in to production in a clean profile, end the session from Clerk's Dashboard, wait past the token's one-minute life, and load a page.
- Whether Next.js 16.5.1, which #1852 released, sends more prefetches than 16.4.6 did. Seven requests in a minute are enough on any version.

## Impact

- A visitor in this state gets six requests a clock minute, as measured at 17:49Z. One load of the home page used all six. The 429 page tells them to wait a minute, and the next page they load uses the minute up again.
- The way out is read from the code, not tested: after a quiet minute, open `/sign-in` directly and sign in, or clear the site's cookies. Signing in should end it, because a current suffixed session is not counted.
- The refusals protect nothing: Clerk makes no Backend API call for these requests.
- This is P2 with a workaround. If an ended session routinely leaves these cookies, returning subscribers could face the limit on every return after a lapse. The fix comes before the first live sale.

## Options

1. **Do not count a GET whose plain `__client_uat` and the instance's suffixed one, read as Clerk reads them, are both exactly `0`,** unless it carries an `Authorization` header. Clerk then refreshes nothing, as Evidence shows. Two things keep BUG-323's rule whatever a sender puts in those cookies. With no handshake value, Clerk returns before it verifies a token. And the proxy hands an uncounted GET to Clerk without its refresh cookies (DEBT-503 item 4). The second has one exception: if the runtime refuses to copy the request, Clerk gets the original with its refresh cookies, and the `clerk_refresh_cookie_strip_failed` log line and alert are the only signal. The first reason then stands alone. The cost: the stale cookies stay in the browser, and the limiter copies one more of Clerk's choices, which a Clerk upgrade can change. The SDK table test is what catches that.
2. **Expire the stale cookies** when the proxy sees this shape. It ends the state for good, but the proxy would then write Clerk's own cookies, the HttpOnly refresh cookie included, and a wrong match signs a live visitor out.
3. **Answer an over-limit session signed out instead of with a 429,** by handing its GET to Clerk without the refresh cookies. It would end the wall for every over-count, known or not, but it changes what the limit does for every session, a wider decision than this defect needs.
4. **Exempt router prefetches, or raise the session limit.** Rejected: full page loads were refused too, and a higher limit applies to every session.
5. **Leave it.** Rejected: the visitor is turned away to protect an allowance their requests do not spend.

## Resolution (decided)

Option 1, decided by the filing session on 2026-12-14 after a second agent's challenge. The challenger walked both code paths and, the `Authorization` case aside, could not build a request that option 1 leaves uncounted while Clerk calls its Backend API.

- The exception requires an absent `Authorization` header. The proxy rejects even an empty header before Clerk, while the old current-session check in `expiredSessions` tested only for a nonempty value. On a GET with a refresh cookie, an expired session token in the header can trigger a refresh regardless of `__client_uat`.
- It applies to the refresh count only. A handshake value is counted as before.

Options 2 and 3 are not taken.

#1872 checks both client times in `expiredSessions` when the limiter knows the instance and the request has no Authorization header. It was released in #1880 on 2026-12-22, live at 03:04:35Z.

## Verification

- [x] Red first. The SDK table caught the limiter counting the stale plain session without a Backend API call. With the fix, the table requires both zero client cookies for the instance to give no call and no count on these header-free GETs.
- [x] No Backend API call went uncounted across the table. The SDK tried to refresh the expired bearer token beside both zero cookies and the limiter counted it. The table passed again with `@clerk/backend` 3.37.0 after #1858. The empty-header and handshake controls also passed.
- [x] Production, 2026-12-22, by the fixing session, with the owner's yes for the browser. The same browser sent eight GETs for one page at the start of a clock minute, once just before the release and once after it, on the deployment that holds the fix:
  - **Before,** 02:40:02Z to 02:40:03Z: six answered 200 and two 429. Production logged two `clerk_backend_call_refused` lines, both `signed-in-session`, at 02:40:03Z. The 200s were cached copies whose `Date` headers read 02:33:22Z, so the browser's clock and the log lines place this run in one minute, not the headers.
  - **After,** 03:05:02Z: all eight answered 200, every `Date` header reading 03:05:02Z. Production logged no `clerk_backend_call_refused` and no `clerk_backend_call_limiter_failed` line in that minute. An unauthenticated cron request at 03:05:28Z logged its warning, so the deployment's logs were arriving.
  - **Cookies,** read just before and just after each run and the same all four times: the expired `__session` with its `sid`, no suffixed `__session`, and both `__client_uat` at `0`.
  - **Limit.** The requests' cookie headers could not be read, and the refresh cookie is HttpOnly. The planned check of it in the browser's network panel was therefore not met. The two refusals prove it was sent at 02:40Z, since the limiter counts no request as `signed-in-session` without it. That it was still sent at 03:05Z is inferred: the readable cookies had not changed. If it was not, the "after" run shows nothing about the fix, and the table test stands alone.

## Related

BUG-323 (the limiter), BUG-374 (an earlier over-count for a returning visitor), BUG-369 (an expired token in an `Authorization` header) and DEBT-503 (the limits, and the withheld refresh cookies). Found in the production check after promotion #1852.

Corrected 2026-12-17: distinguished an absent header from an empty one, qualified Clerk's handshake and the table's coverage, and removed the customer claim.

Corrected 2026-12-21: updated the installed Clerk source references after #1858 and traced the cookie, handshake and bearer paths again. The stale-cookie result is unchanged.
