# BUG-411: The Pricing Page Keeps One Person's Opt-In for the Next

**Status:** Verifying — promotion, then requiring the field in both forms; due 2027-01-15
**Priority:** P3
**Date:** 2027-01-01

---

## Summary

When a second person signs in to a browser that someone else has been using, they can find that person's plan dialog open on the pricing page, with the renewal box already ticked. **Subscribe** there starts their checkout on the first person's agreement.

## Evidence

Found on 2027-01-01 by the independent review of BUG-409's fix, and repeated in production builds of the code before this fix (real pages and Clerk's real middleware, over fakes). For accounts whose subscription has ended:

1. In one tab, person 1 opens a plan on `/pricing`, ticks the renewal box and presses the browser's Back button.
2. In a second tab, person 1 signs out and person 2 signs in.
3. In the first tab, person 2 clicks **Pricing**. The dialog is open and the box is ticked.

Two other ways lead there:
- **A tab that slept.** Person 1 leaves the dialog open, and the browser puts that tab to sleep before the account changes in the second one. Person 2 opens the tab and presses **Subscribe**. Nothing has to fail for this.
- **One tab.** Person 1's subscription ends while they use the app, which sends them to `/pricing`. They tick the box and press Back into the app. Their session then ends by itself, and person 2 signs in.

Signing out with the menu and signing in again in the same tab does not show it, in any of 86 ways tried. Next.js keeps only the last two pages a person left, and the pages on that route push `/pricing` out.

Next.js keeps those pages with what the person entered, and a change of account does not load the app again. BUG-409 keyed the signed-in layout by the learner, which drops every page under `/app`. `/pricing` is outside that layout. `app/pricing/page.test.tsx` renders each person's page from nothing, so no test saw it.

With a trial offer the first way shows the dialog with the box clear, because the form is keyed by the offer's signature, which names the person (DEBT-414 F19b). For the same reason the server already refused a trial shown to someone else. A paid offer named nobody.

The add-card form of a running trial had the same gap in one rare case. It named the plan, the trial's end and the text version, but no person. Ends are whole minutes, so two people whose trials were offered in the same minute can share all three. Then a tab that slept could open Stripe's card page for person 2 on person 1's tick. The signed-in layout's key covers the other ways, because the form is under `/app`.

The reviews of this fix found a second fault in that form, older than it. After a refusal, Billing says to review the terms in the trial banner. That banner is in the shared layout, which keeps what the server last sent when an action redirects. So it went on offering what had just been refused. A learner who had canceled their trial in another tab read "cancellation is scheduled" on the page and "Add a card to keep access" above it. Person 2 could keep person 1's form, and then every try was refused until they loaded the page again.

## Impact

The renewal box must be the buyer's own choice, apart from Stripe's box for the Terms (DEBT-414 F03, ADR-027 decision 4). Person 2 could start a checkout without ticking it, and after they paid, the app would keep the first person's tick as their agreement. It needs two accounts in one browser, such as on a shared computer. No personal information is shown.

## Options

1. Key the pricing view by the person, as the signed-in layout is. A tab that slept has not rendered again, so it keeps the old dialog.
2. Load the app again on sign-out. That drops every kept page, but not when a session ends by itself and someone else signs in.
3. Close the dialog when its page is hidden. The same person would then lose their place on Back and Forward.
4. Have the server refuse terms that were shown to someone else, as it does for a trial.

## Resolution (decided)

Options 1 and 4. With option 1 (`DeferredPricingView` in `app/pricing/page.tsx`) the next person gets their own page wherever it renders again, and the same person keeps their open dialog. Option 4 covers the tab that has not rendered again. Both forms, for checkout and for a trial's card, say whom they were shown to, and the server refuses them from anyone else (R44; ADR-027's amendment of 2027-01-01). If checkout refuses the terms, the page shows person 2 the current offer, with the box clear. After a refused card, the trial banner is refreshed, so it shows the signed-in person's own terms or state. The consent text and its version did not change.

A page opened before the release does not say whom it was shown to. The release it came from answers it until that release is 12 hours old (Skew Protection). Cutting such pages off early could also interrupt an exam in progress, so this fix does not. After that the new server answers: it sells nothing, shows the current offer or opens Billing, and asks again. It does not count that as a broken page (DEBT-559). So a later page that lost the field by mistake would fail in silence. That kindness ends with this record.

## Verification

- [x] In `app/pricing/page.browser.spec.tsx` the next person finds the dialog closed and the box clear. Where the first person's dialog is still on the screen, **Subscribe** starts nothing, and the second person is asked again. `create-checkout-session-offers.test.ts` refuses a paid offer shown to someone else, and `create-trial-payment-method-setup-session.test.ts` refuses a card on terms shown to someone else. Each failed first, and undoing any one part of the server check makes a test fail. `tests/e2e/trial-add-card.spec.ts` schedules a trial's cancellation in the database while its page is open: the refused form leaves a banner that says so.
- [x] The three ways above in a production build with the fix. For the tab that slept (held by the browser's debugger), paid and trial offers were tried in all four combinations: no checkout starts, the dialog shows person 2's own terms with the box clear, and once they tick it their checkout starts. For one person, buying, Back and Forward, error messages, `?plan=` and focus work as before.
- [ ] Before promotion, run [Billing & Entitlement](../guides/qa/billing-and-entitlement.md), and repeat steps 1 to 3 on the dev preview with two test accounts whose subscriptions have ended; with a trial offer the box was clear before the fix too. Then verify promotion.
- [ ] At least a day after the release, require the field in both forms (`app/pricing/subscribe-to-plan.ts` and `app/(app)/app/trial-payment-method-action-handler.ts`), so that a form without it raises the alert, and drop that exception from [Observability](../architecture/observability.md#operational-alerts).

## Related

BUG-409, which keyed the signed-in pages by the learner, and BUG-413, another control outside them that a kept page left stuck.
