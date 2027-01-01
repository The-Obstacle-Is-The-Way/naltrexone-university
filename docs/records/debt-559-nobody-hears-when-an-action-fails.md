# DEBT-559: A Button Can Fail for Everyone and Nobody Hears

**Status:** Open — alert the owner when an action fails as a correct app never does; due 2027-01-05
**Priority:** P2
**Date:** 2027-01-01

---

## Summary

When a page sends something the server cannot accept, the server refuses it and counts that as the visitor's mistake. Nothing is logged and nothing reaches Sentry. But learners type very little, and the forms check it first. So a refusal nearly always means our own page is wrong, and the button fails for everyone. Two such buttons were live for seven months (BUG-403, BUG-406). Found by asking why nobody had noticed them.

## Evidence

1. **What one failed call leaves behind**, tested on 2027-01-01 through `createAction`, which all 32 actions use:

   | What went wrong | The page is told | Server log | The browser's report to Sentry |
   |---|---|---|---|
   | The page sent a made-up ID (BUG-403) | Invalid input | nothing | never |
   | A use case refused what the page sent | its reason | nothing | never |
   | **Our own reply broke our own check** | Invalid input | nothing | never |
   | Any other error | Internal error | one line | only where the page asks for it |

   The third is the server's own fault, counted as the visitor's. Nine actions check their replies, and so does every stored reply (`execute-idempotent.ts`).
2. **The code.** `handleError` skips every failed check (`src/adapters/controllers/action-result.ts`), and the browser drops `VALIDATION_ERROR` (`src/application/errors/error-diagnostic-policy.ts`).
3. **Pages do not always ask.** When submitting an answer or starting a session fails, the page shows the error and reports nothing, whatever the error was.
4. **Two refusals are ordinary:** a plan's offer, or a trial's add-card terms, changed after the page showed them.
5. **An address is the one thing a learner can get wrong.** `/app/practice/<not an ID>`, and a question's address with a broken `attemptId` or `sessionId`, are sent on unchecked. The learner reads "Invalid input", with a **Try again** that cannot work.
6. **The page tests could not see it.** Their stand-ins for the server accept anything. A scratch check on 2026-12-31 passed the 1,967 calls of 36 test files through the real input checks, and found BUG-406 at once.

An alert would be quiet. Production logged no internal error in the last 24 hours, and two runs of all 106 E2E tests logged none.

## Impact

A broken button is found only when a learner complains or someone tests it by hand. That includes paying, answering and starting a session.

## Options

1. **Alert from the server, in `createAction`.** One place sees every action's outcome, and the alerts that email the owner exist (DEBT-505).
2. **Report from the browser,** as for other errors. Each page must remember to ask, ad blockers stop Sentry, and forms handled on the server never get there.
3. **Only log it.** Nobody reads the logs (DEBT-505).
4. **Alert after many refusals of one action.** With few learners that can take weeks, and one refusal already proves the fault.
5. **Catch it before release:** page tests pass what they send through the real input checks. It finds only what a test does, so it adds to an alert and does not replace it.

## Resolution (decided)

Options 1 and 5.

1. `createAction` raises an alert when an action fails in a way a correct app never does. Each kind sends at most one email in six hours.
   - `action_contract_broken`: it refused what the page sent, or its own reply broke its check.
   - `action_failed`: an internal or Stripe error.
2. The log line beside it names the action, and the fields that were refused. It never holds what was in them.
3. No alert for a changed offer or changed terms, which get a reason of their own, nor for anyone who is not signed in: a stranger can send Pricing a malformed form. Not subscribed, too many tries, not found and conflicts stay as they are.
4. The forms that read their own fields first (Pricing, adding a card, removing a bookmark) follow the same rule.
5. The practice and question pages check the ID in their address, and say that it does not exist.
6. Browser tests check every call to a stand-in action against the real action's input check.

**Limits.** A page that stays open more than 12 hours after a release can be refused once its release is gone, and that alert needs nothing. So does one from a learner who changes a request by hand.

## Verification

- [ ] Tests that fail first, for each row of the table and each exception.
- [ ] With the alert in place, all E2E tests pass and raise none.
- [ ] On the dev preview, a request with a made-up ID raises one alert, and a second within six hours raises none.
- [ ] After promotion, the same on production, and the owner has the email.

## Related

BUG-403 and BUG-406 are the two faults. DEBT-505 built the alerts. BUG-348 decided what an action logs. DEBT-556 is about the database being down.
