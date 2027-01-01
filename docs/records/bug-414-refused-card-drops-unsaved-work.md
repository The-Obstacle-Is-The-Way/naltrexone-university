# BUG-414: A Refused Card Drops Unsaved Work on Other Pages

**Status:** Verifying — promotion remains; due 2027-01-15
**Priority:** P4
**Date:** 2027-01-01

---

## Summary

A learner on a trial leaves something unfinished on a page, such as an exam choice that is not saved yet. They press **Add a card to keep access** in the banner, and the app refuses. It takes them to Billing, which says that no card was added. When they go back, the choice is gone. After an ordinary link to Billing it is still there.

## Evidence

Found on 2027-01-01 by the independent review of BUG-411's fix, and measured in production builds (the real pages, over fakes):

| How they left the page | An exam choice not saved yet, on Back | A changed question count on Practice, on Back |
|---|---|---|
| A link to Billing | still there | still there |
| A refused card | gone | gone |

The action ended with `redirect()`. When a form's action redirects, Next builds everything around that form again, up to the nearest route boundary (`redirect-boundary.js` in Next 16.5.2: "so that we can remount the subtree"). This form is in the trial banner, and the banner is in the layout around every signed-in page. So the pages Next keeps for the learner were built again too. The app's other forms that redirect sit inside one page, and rebuild only that page.

## Impact

What was not saved on the last pages is lost. The learner can see it: the question comes back without their choice. Saved answers stay. It takes a trial without a card, and a refusal: the trial changed in another tab, too many tries, or Stripe did not answer.

## Options

1. The action answers that it refused, and the browser moves to Billing. Next treats that like any link.
2. Show the refusal in the dialog and stay on the page. Billing already has the message, and the dialog can be gone once the banner is current (BUG-411).
3. Give the banner a route slot of its own, so that only the banner is built again. A new kind of route for one form.

## Resolution (decided)

Option 1. The dialog closes, Billing says that no card was added, and the banner becomes current. Someone who closed the dialog before the answer came stays where they are, and a short message tells them. If they have opened it again by then, nothing tells them: a message would lie blurred behind the dialog, and the dialog has the current terms. An answer to an earlier press leaves a later one alone.

A page opened before the release cannot read the new answer. Its form does not say whom the terms were shown to, so the server knows such a page and still redirects it. BUG-411's last step ends that.

Unchanged: if the connection drops or the server fails, the app's error page appears.

## Verification

- [x] Tests that failed first. `trial-payment-method-actions.test.ts`: a refusal is an answer, and only a page from before the release gets a redirect. `trial-payment-consent-dialog.browser.spec.tsx`: a refusal closes the dialog, opens Billing and refreshes the banner; someone who closed the dialog stays and is told; a refusal of an earlier press leaves a later one alone.
- [x] A production build of the fix: both the exam choice and the question count are still there on Back. With the server replaced by a newer build meanwhile, 19 refusals of 19 reached Billing.
- [x] `tests/e2e/trial-add-card.spec.ts`: "a refused card keeps what the learner left on another page" fails without the fix. "a refused card leaves a trial banner that is current" fails when the browser does not ask for the banner again.
- [ ] Before promotion, repeat it on the dev preview with the add-card steps of [Billing & Entitlement](../guides/qa/billing-and-entitlement.md), with a refusal that leaves the terms the same. Then verify promotion.

## Related

BUG-411, whose fix refreshes the banner after a refusal.
