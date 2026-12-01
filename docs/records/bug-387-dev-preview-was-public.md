# BUG-387: The Dev Preview Was Public

**Status:** Verifying — the 2026-12-02 cron check-in, then a new bypass value; due 2026-12-03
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
3. **Both provider webhooks carry it** as the `x-vercel-protection-bypass` query parameter: Stripe's test endpoint `we_1UQ2wp…`, updated with the Stripe CLI, and the Clerk development endpoint, pasted by the owner in Clerk's Dashboard. Resend has no preview endpoint.
4. **The app no longer sends the value to Sentry.** A webhook's URL now holds the value, and the server sends 5% of requests' spans, URL included. One span, as read at about 20:52Z, holds it raw: this session's own test request at 19:41:44Z. Each later request that carries the value can add another until the filter is live. `lib/sentry-data-collection.ts` now filters the name term `bypass` in headers and query parameters. The same list makes a document opened with the parameter withhold its native CSP reports, which carry the document's URL.
5. **The documents.** `docs/architecture/environments.md`, which told operators to keep previews public, now describes the protection, how to pass it and how to change the value. The Stripe and Clerk integration documents and the QA method and billing guide say how each reaches a preview now.

## Verification

All on 2026-12-01, signed out unless stated.

- [x] Production is still public: `/`, `/pricing` and `/api/health` on `addictionboards.com` answer 200.
- [x] The preview is closed: a GET of `/`, `/api/health` or `/api/stripe/webhook` on the `dev` alias answers 302 to Vercel's login, and an unsigned POST to either webhook route answers Vercel's 401. The production deployment's own address and its `git-main` alias answer 302 too.
- [x] The value passes: with it, `/api/health` answers 200 as a header and as a query parameter, on the deployment built before it existed. An unsigned POST then reaches the app, which answers 400 from each webhook route. A wrong value answers 302.
- [x] Clerk delivers: the Dashboard's `user.created` example shows in the request log at 19:46:50Z as a POST from Svix answered 200. The app ignores that event type.
- [x] Stripe delivers: `evt_1UhwYUKI…`, an already-processed `checkout.session.expired` resent at 20:25:46Z, shows in the request log as a POST from `Stripe/1.0` answered 200, and its `pending_webhooks` returned to 0.
- [x] The one Shareable Link on the alias, made 2026-11-24, expired the next day: a request with it ends at Vercel's login.
- [x] The filter holds: with the installed SDK, a sampled request whose URL carries the parameter sends spans without its value, and the unit tests cover the header and query-parameter lists.
- [ ] The cron jobs still run. Vercel's cron jobs page, read on 2026-12-01, does not say whether Deployment Protection affects them; it says only that they are invoked "on the production deployment serving your production domain". Read Sentry's `send-renewal-notices` monitor for a check-in from the 2026-12-02 run, scheduled for 09:00Z. That run also raises `stripe_reconcile_stopped` if the 08:00Z reconcile did not start (`docs/architecture/observability.md`). Sentry's workflow 6142118 is set to email the owner on a missed check-in. If either job missed, tell the owner before changing the protection.
- [ ] The value is replaced, since one Sentry span holds the current one. Once the filter is live on the dev preview: create a second value, move both webhook addresses to it (the owner pastes each), confirm a delivery from each, and delete the first, as `docs/architecture/environments.md` describes. Then close this record.

## Related

- BUG-080, which turned the protection off.
- DEBT-539, whose gate runs on the dev preview.
- `docs/architecture/environments.md`, "Previews Need a Vercel Login".
