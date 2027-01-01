# DEBT-559: A Button Can Fail for Every Learner and Nobody Hears

**Status:** Open — alert the owner when a page's request is refused; due 2027-01-05
**Priority:** P2
**Date:** 2027-01-01

---

## Summary

When one of our pages sends something the server does not accept, the server refuses it and counts that as the visitor's mistake. Nobody is told. But learners type very little, and the forms check it first. So a refusal nearly always means that the page itself is wrong, and that its button fails for everyone who uses it that way. Two such buttons were live for over six months (BUG-403, BUG-406). The owner asked on 2027-01-01 for an alert.

Rewritten on 2027-01-01 after an independent challenge: one alert per request instead of two for all, internal errors as a step of their own, and several facts corrected.

## Evidence

1. **Who hears of a request that fails,** read from the code and tried through `createAction` on 2027-01-01:

   | What went wrong | The page is told | Server log | The browser's report to Sentry |
   |---|---|---|---|
   | The page sent a made-up ID (BUG-403) | Invalid input | nothing | never |
   | A use case refused what the page sent (BUG-415) | its reason | nothing | never |
   | The app's own code, the database or Stripe failed | Internal error | one line | only where the page asks |

2. **The pages do not ask where it matters most.** No page reports a failed reply to loading a question, answering it, saving a draft, starting a session or submitting an exam. Forms that the server handles have no browser report at all: Subscribe, adding a card, managing or canceling a subscription, and removing a bookmark. DEBT-505 found that nobody reads the logs.
3. **The code.** `handleError` logs only unexpected codes (`src/adapters/controllers/action-result.ts`). `src/application/errors/error-diagnostic-policy.ts` lists `VALIDATION_ERROR` as an expected outcome, for both the log and the browser.
4. **Two refusals are ordinary.** The offer on Pricing, or the terms for adding a card, changed after the page showed them. The first carries a reason (`SubscriptionOfferChanged`). The second does not.
5. **An address is the one thing a learner can get wrong.** `/app/practice/<not an ID>`, and a question's address with a broken `attemptId` or `sessionId` or a slug over 255 characters, are sent on unchecked. The learner reads "Invalid input" beside a **Try again** that cannot work.
6. **How often it happens is unknown,** because a refusal leaves no trace.

## Impact

A broken button is found when a learner complains or someone tries it by hand. That includes paying, answering and starting a session.

## Options

1. **Look at each reply just before it leaves the server,** and alert on a refusal. It sees every request, forms included, and the alerts that email the owner exist (DEBT-505).
2. **Report refusals from the browser,** in the one wrapper that all 25 of its requests pass through. About ten lines. Ad blockers stop it for some visitors, and it never sees the forms, paying among them.
3. **Only log refusals.** Nobody reads the logs.
4. **Alert after several refusals of one request.** With few learners, that can take weeks. One refusal already proves the fault.

## Resolution (decided)

Option 1, in two steps. Each is a pull request of its own.

**Step 1, by 2027-01-05: refusals.**

1. `reportBrokenRequest(name, reply)` wraps the 25 requests in the `*-actions.ts` files, the exam submission's route and the forms above. It returns the reply unchanged.
2. A `VALIDATION_ERROR` without a reason raises one alert, `page_request_refused`, which names the request. So a correct page that can meet a refusal needs a reason for it: the changed card terms get one.
3. Each request has its own six-hour cooldown, so a refused bookmark cannot hide a refused payment. The names form a closed list, and the alert carries nothing the page sent.
4. A log line beside it names the request and the fields that were refused, not what was in them.
5. Only for a signed-in visitor. Anyone can send a malformed request to a public page.
6. It is sent after the reply (Next's `after`), so the learner does not wait for it.
7. The practice and question pages check the address, and say that the page does not exist.

**Step 2, by 2027-01-15: failures.** The same function raises `page_request_failed` when the same request fails with an internal or Stripe error a second time in a day. One brief failure needs nobody. A reply of ours that breaks our own check becomes an internal error: today the learner reads "Invalid input" for it, though their request may have been carried out.

**Limits.**

- Anyone with an account can set off or silence an alert by sending a made-up request. [Observability](../architecture/observability.md#operational-alerts) says that what any account can trip never alerts. This is an exception, because a real refusal means a broken button. The cooldown bounds it to one email for each request in six hours.
- A page left open for more than 12 hours after a release can be refused once its own release is gone. That alert needs nothing.
- A request that reaches no code of ours, such as one Next itself refuses, is not seen.
- Lists that the server draws (History, Bookmarks, the Dashboard) take their input from the address, and stay out.

## Verification

- [ ] Step 1. Tests that fail first: an alert for a refusal by the input check and by a use case, none for a refusal with a reason, for a visitor who is not signed in or for any other reply, and one each for two different requests.
- [ ] Step 1. A test fails if a new request or form skips the function.
- [ ] Step 1. In a full E2E run, the server log shows `page_request_refused` only for the three tests that send a bad ID on purpose.
- [ ] Step 1. On the dev preview, a request with a made-up ID puts one alert in Sentry, and a second one puts none. After promotion, the same on production, and the owner has the email.
- [ ] Step 2. Tests that fail first: none for the first failure of a request, one for the second, and one at once when the counter itself cannot be read.

## Related

BUG-403, BUG-406 and BUG-415 are faults it would have shown. DEBT-560 catches them before a release. DEBT-505 built the alerts, and BUG-348 decided what an action logs.
