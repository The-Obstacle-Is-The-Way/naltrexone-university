# BUG-387: The Dev Preview Was Public

**Status:** Verifying — closes as Resolved: the cron jobs ran and the bypass value was replaced on 2026-12-02
**Priority:** P0
**Date:** 2026-12-01

---

## Summary

Until 2026-12-01, every preview deployment of this project answered anyone, with no Vercel login. That includes the `dev` branch alias, whose database holds the question bank.

The paywall did not protect it there. The preview runs Clerk's development instance and Stripe's test mode, so a made-up `+clerk_test` address with Clerk's published test code made an account, a trial needed no card, and Stripe's published test card paid for a subscription.

It was found on 2026-11-28 and the owner was told that day. It stayed out of this repository until the fix was deployed and the owner approved disclosure on 2026-12-01, as the index's rule for an exploitable finding requires.

## Evidence

Read on 2026-12-01, before the fix:

- **No protection.** Vercel's project record had Vercel Authentication off and no password protection.
- **The content.** The `dev` preview's database held 950 published questions, and 948 of them are not the repository's tracked placeholders.
- **The address was findable.** The repository is public, GitHub lists its Preview deployments, and the alias follows Vercel's naming pattern.
- **The accounts.** The database held 11 users and no deleted-account tombstone, which a deletion leaves only when Clerk's webhook delivers it. Ten are the owner's, the E2E account's or QA's. The eleventh is a friend of the owner's, shown the site on 2026-02-11: one session and two answers in its first four minutes and nothing since. The owner identified it on 2026-12-01.

So nothing shows the bank was copied. The database cannot prove it was not: it records sessions and answers, not page reads.

**How it came about.** BUG-080 (2026-02-06) turned Vercel Authentication off because it stopped Clerk's and Stripe's webhooks at the preview. It reasoned that previews hold no production data, and that Protection Bypass for Automation cost extra. Neither holds now: the preview's database holds the real bank, and Vercel's documentation, read on 2026-12-01, lists the bypass on all plans.

## Impact

The question bank is the product. Anyone who found a preview address could have had lasting free access to all of it, and a copy cannot be taken back.

## Options

1. **Vercel Authentication, with a bypass value on the provider webhooks.** Costs nothing on the current plan. A signed-out client no longer reaches a preview.
2. **Keep previews public and keep real questions out of their database.** Gated QA runs on the dev preview, DEBT-539's practice run included, so placeholders would have to stand in for the bank there.
3. **Password Protection.** Vercel's settings page offered it on 2026-12-01 as a paid Pro-plan feature, and webhooks would still need the bypass.

## Resolution (decided)

Option 1, decided by the owner and done on 2026-12-01, in session:

1. **The owner turned Vercel Authentication on,** with Standard Protection, at about 19:33Z. Deployment and branch addresses under `*.vercel.app` now need a Vercel login from the owner's team; Vercel reports the setting as `all_except_custom_domains`. `addictionboards.com` stays public, and `www.addictionboards.com` and `naltrexone-university.vercel.app` still redirect to it.
2. **One Protection Bypass for Automation value,** labeled `preview webhooks`. At the owner's request this session created it through Vercel's API, with the value never printed.
3. **Both provider webhooks carry it** as the `x-vercel-protection-bypass` query parameter: Stripe's test endpoint `we_1UQ2wp…`, updated with the Stripe CLI, and the Clerk development endpoint, pasted by the owner in Clerk's Dashboard. Resend has no preview endpoint. On 2026-12-02 a second value, labeled `preview webhooks, second value`, replaced the first on both, each pasted by the owner (Verification).
4. **The app no longer sends the value to Sentry.** A webhook's URL now holds the value, and the server sends 5% of requests' spans, URL included. Thirteen spans hold the first value raw, from this session's own test request at 19:41:44Z through 23:30:01Z, all before the filter was live on the dev preview. `lib/sentry-data-collection.ts` now filters the name term `bypass` in headers and query parameters. The same list makes a document opened with the parameter withhold its native CSP reports, which carry the document's URL. Corrected 2026-12-02: thirteen spans, not the one read at about 20:52Z.
5. **The documents.** `docs/architecture/environments.md`, which told operators to keep previews public, now describes the protection, how to pass it and how to change the value. The Stripe and Clerk integration documents and the QA method and billing guide say how each reaches a preview now.

## Verification

All on 2026-12-01, signed out unless stated.

- [x] Production is still public: `/`, `/pricing` and `/api/health` on `addictionboards.com` answer 200.
- [x] The preview is closed: a GET of `/`, `/api/health` or `/api/stripe/webhook` on the `dev` alias answers 302 to Vercel's login, and an unsigned POST to either webhook route answers Vercel's 401. The production deployment's own address and its `git-main` alias answer 302 too.
- [x] The value passes: with it, `/api/health` answers 200 as a header and as a query parameter, on the deployment built before it existed. An unsigned POST then reaches the app, which answers 400 from each webhook route. A wrong value answers 302.
- [x] Clerk delivers: the Dashboard's `user.created` example shows in the request log at 19:46:50Z as a POST from Svix answered 200. The app ignores that event type.
- [x] Stripe delivers: `evt_1UhwYUKI…`, an already-processed `checkout.session.expired` resent at 20:25:46Z, shows in the request log as a POST from `Stripe/1.0` answered 200, and its `pending_webhooks` returned to 0.
- [x] The one Shareable Link on the alias, made 2026-11-24, expired the next day: a request with it ends at Vercel's login. Another session reports making it through the Vercel MCP's `get_access_to_vercel_url` for that day's billing QA, and the times match. Read on 2026-12-02: the project's 45 addresses hold no live link.
- [x] The filter holds: with the installed SDK, a sampled request whose URL carries the parameter sends spans without its value, and the unit tests cover the header and query-parameter lists. On the dev preview, each of the nine spans that name the parameter from 2026-12-02T00:12:04Z through 07:07:58Z shows `[Filtered]`, as read at about 10:02Z that day. Read again at 2026-12-02T21:52Z: no span after 2026-12-01T23:30:01Z holds a value raw.
- [x] The cron jobs still run. Vercel's cron jobs page, read on 2026-12-01, does not say whether Deployment Protection affects them. On 2026-12-02 Vercel's request log shows each job as a GET from `vercel-cron/1.0` to the production deployment's own `*.vercel.app` address, answered 200: the reconcile at 08:50:11Z and the renewal notices at 09:54:04Z. Sentry's `send-renewal-notices` monitor checked in `ok` at 09:54:10Z, and that run raised no `stripe_reconcile_stopped`, which it does when the reconcile has not started (`docs/architecture/observability.md`).
- [x] The value is replaced, on 2026-12-02, since Sentry's spans hold the first one. This session created a second value through Vercel's API at 00:00:17Z. The owner pasted the new address into Stripe's test endpoint at about 20:06Z and into Clerk's development endpoint at about 20:09Z. Stripe's endpoint, read back and compared without printing it, held the second value, and its delivery was confirmed before the deletion: `evt_1UiGZH…`, an already-processed `checkout.session.expired` resent at 20:06:42Z, was answered 200. Clerk's new address was checked before the owner pasted it: this session's unsigned POST to it at 20:07:14Z was answered 400 by the app, so it had passed the login. The first value was deleted at about 20:12Z: with it `/api/health` on the `dev` alias then answered 302, and with the second, 200. This record had planned to confirm Clerk's own delivery first; that was not done: a 200 while both values worked could not show which value Clerk held, and no command reads Clerk's saved address. This session chose that order and told the owner when it deleted the value. After the deletion the request log shows a delivery from each provider answered 200: Stripe's at 21:39:33Z, and Clerk's replayed `user.created` example at 21:47:23Z. So the thirteen spans hold a value that opens nothing. Minutes before its deletion the first value also appeared in this session's transcript: Stripe's webhook list displays the end of each address, and a screenshot and copied text of that page carried it. The second value is not there: a search of the transcript's text finds none of it, and the one screenshot sent after the pastes showed no address.

## Related

- BUG-080, which turned the protection off.
- DEBT-539, whose gate runs on the dev preview.
- `docs/architecture/environments.md`, "Previews Need a Vercel Login".
