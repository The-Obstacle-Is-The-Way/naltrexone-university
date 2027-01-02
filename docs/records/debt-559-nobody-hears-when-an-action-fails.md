# DEBT-559: A Button Can Fail for Every Learner and Nobody Hears

**Status:** In Progress — promote step 1's alert on refused requests, due 2027-01-05; then build step 2 by 2027-01-15
**Priority:** P2
**Date:** 2027-01-01

---

## Summary

When one of our pages sends something the server does not accept, the server refuses it and counts that as the visitor's mistake. Nobody is told. But learners type very little, and the forms check it first. So a refusal nearly always means that the page itself is wrong, and that its button fails for everyone who uses it that way. Two such buttons were live for over six months (BUG-403, BUG-406). The owner asked on 2027-01-01 for an alert.

Two independent challenges on 2027-01-01 changed the plan. The first led to one alert per request instead of two for all. The second found that some forms refuse before any reply exists, that two requests would have shared one email, and a smaller place for the code. A review of the built code then found that five refusals could hide a broken payment button.

## Evidence

1. **Who hears of a request that fails,** read from the code and tried through `createAction` on 2027-01-01:

   | What went wrong | The page is told | Server log | The browser's report to Sentry |
   |---|---|---|---|
   | The page sent a made-up ID (BUG-403) | Invalid input | nothing | never |
   | A use case refused what the page sent (BUG-415) | its message | nothing | never |
   | The app's own code, the database or Stripe failed | Internal error | one line | only where the page asks |

   Two forms are the exception for refusals: Subscribe and adding a card log a line of their own. DEBT-505 found that nobody reads the logs.
2. **The pages do not ask where it matters most.** No page reports a failed reply to loading a question, answering it, saving a draft, starting a session or submitting an exam. Forms that the server handles have no browser report at all: Subscribe, adding a card, managing or canceling a subscription, and removing a bookmark.
3. **The code.** `handleError` logs only unexpected codes (`src/adapters/controllers/action-result.ts`). `src/application/errors/error-diagnostic-policy.ts` lists `VALIDATION_ERROR` as an expected outcome, for both the log and the browser.
4. **Three forms refuse before they ask.** Subscribe, adding a card and removing a bookmark check their fields first and send the visitor back with an error. No reply exists that an alert could look at. Subscribe also reads a trial that came without its end or signature as an offer that has changed.
5. **Two refusals are ordinary.** The offer on Pricing, or the terms for adding a card, changed after the page showed them. The first carries a reason (`SubscriptionOfferChanged`). The second does not.
6. **An address is the one thing a learner can get wrong.** `/app/practice/<not an ID>`, and a question's address with a broken `attemptId` or `sessionId` or a slug over 255 characters, were sent on unchecked. So was a place in History's list (`offset`) above 10,000. The learner read "Invalid input" beside a **Try again** that could not work.
7. **A correct page is almost never refused.** The second challenge read all 25 server actions that the pages call. After BUG-415's fix and step 1's check of addresses, a few rare cases are left: a comment over 2,000 characters that a browser extension put into the report form, a browser tool that removes `Origin` from an exam's submission at zero, a hand-made address that names another of the learner's own sessions or answers, and a tab from before the last release.

## Impact

A broken button is found when a learner complains or someone tries it by hand. That includes paying, answering and starting a session.

## Options

1. **Look at each reply just before it leaves the server,** and alert on a refusal. The alerts that email the owner exist (DEBT-505). It can sit in two places:
   - around each function that a page may call. A guard forbids that today (BUG-324), and a new request could forget it;
   - in `createAction`, which builds all 32 requests. Chosen.
2. **Report refusals from the browser,** in the one wrapper that all 26 of its requests pass through. About ten lines. Ad blockers stop it for some visitors, and it never sees the forms, paying among them.
3. **Only log refusals.** Nobody reads the logs.
4. **Alert after several refusals of one request.** With few learners, that can take weeks. One refusal already proves the fault.

## Resolution (decided)

Option 1, in two steps. Each is a pull request of its own.

**Step 1, by 2027-01-05: refusals.**

1. **One place.** `createAction` must be given the request's name. A new request without one does not compile.
2. **What counts** is a `VALIDATION_ERROR` without a reason. So a refusal that a correct page can meet needs a reason: the changed card terms get one.
3. **The forms' own checks** report the same way, and so does the exam route when a request seems to come from another site. A trial that came without a readable end or a signature is reported too.
4. **The alert's kind holds the request's name:** `page_request_refused.setBookmark`. So each request has its own six-hour cooldown and its own email.
5. **At most five of these emails go out in each six-hour window,** whatever the number of requests. Otherwise one account could send over a hundred a day, and use up most of the month's Sentry events. The three requests about paying do not count toward the five, so that others cannot hide them. If the database that holds the count is slow or down, each server counts its own five.
6. **Every refusal writes one warning to the log:** the request, our own message and the names of the refused fields. Never what was sent.
7. **The alert goes out only for a signed-in visitor,** read from the request by Clerk's `auth()`. Anyone can send a malformed request to a public page.
8. **The alert is sent after the reply** (Next's `after`), so the learner does not wait for it. If the sign-in check, `after`, the log or the alert fails, the reply stays as it was.
9. **Addresses.** The practice page with an address that is not an ID, and a question page with a slug that is too long, say that the page does not exist. A broken `attemptId` or `sessionId` in a question's address is ignored. History's place stops at the last one the server takes, and **Next** is no longer offered there.
10. **A reply of ours that breaks our own check** becomes an internal error, and the log names its fields. Otherwise this alert would blame the page for it, also each time the stored error is repeated. Until now the page was told that its request was wrong, though it may have been carried out. The same holds for the record of a new practice session, which our server builds and then checks.

**Step 2, by 2027-01-15: failures.** The same place raises `page_request_failed` when a request fails with an internal or Stripe error a second time in a day. One brief failure needs nobody. If the counter itself cannot be read, one alert without a name goes out, since every request would fail that way. The same counter also counts "the offer changed" on Subscribe and adding a card. A page that shows the current terms is refused for that once at most, so a page that always shows old ones would otherwise fail in silence. This step also decides what should happen when one provider's webhooks keep failing their signature check: a wrong secret refuses every delivery, and only the log shows it.

**Limits.**

- [Observability](../architecture/observability.md#operational-alerts) says that what any account can trip never alerts. This is an exception, because a real refusal means a broken page.
- Rules 4 and 5 bound the number of emails. An alert that they hold back is not kept and sent later. Only another refusal, once the cooldown or the window has ended, can raise it. So one refusal alone may bring no email. The log has every refusal.
- Pages already open call the new code at once when a release replaces one that is more than 12 hours old (Skew Protection counts from a release's creation). If the new code asks for more than those pages send, it refuses them. So a stricter check must handle what older pages send for at least a day ([input compatibility](../guides/release/promote-to-production.md#input-compatibility)).
- A request that reaches no code of ours, such as one Next itself refuses, is not seen. Neither is a page that asks for something that is not there (`NOT_FOUND`), or that conflicts with what is stored (`CONFLICT`, such as marking a question outside an exam): a learner can meet most of those on a page that works. Two refusals that our pages cannot cause are not reported: an exam submission that is not JSON, and a form action called without form data.

## Verification

- [x] Step 1. Tests that failed first: an alert for a refusal by the input check and by a use case; none for a refusal with a reason, for a visitor who is not signed in or for any other reply; and one each for two different requests, through the real Sentry library.
- [x] Step 1. No sixth email in a six-hour window. When the database does not answer, no sixth from one server. A refused payment still gets its own after the five. A request whose alert was held back can raise one in the next window, if it is refused again.
- [x] Step 1. A reply of ours that breaks its own check raises no such alert, and neither does its error when it is repeated from what was stored (2027-01-02). One that an earlier release stored still does, until it expires within a day.
- [x] Step 1. Each form's own check, and the exam route's, reports under the right name, with the report that it has in production. Turning any of them off fails a test.
- [x] Step 1. Each of the 32 requests, sent something wrong, reports its own name. When the sign-in check, `after` or the log fails, the report ends quietly, so the learner still gets the reply.
- [x] Step 1. In a full E2E run, the server log shows `page_request_refused` only for the three tests that send a bad ID on purpose, all from removing a bookmark.
- [ ] Step 1. On the dev preview, signed in, two different requests with a made-up ID write two warnings and raise two alerts, and a repeat raises none. After promotion, one on production, and the owner has the email.
- [ ] Step 2. Tests that fail first: none for the first failure of a request, one for the second, and one without a name when the counter cannot be read. The same for changed terms.

## Related

BUG-403, BUG-406 and BUG-415 are faults it would have shown. DEBT-560 catches them before a release. DEBT-505 built the alerts, and BUG-348 decided what an action logs.
