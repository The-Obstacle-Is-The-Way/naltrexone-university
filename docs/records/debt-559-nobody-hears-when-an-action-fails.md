# DEBT-559: A Button Can Fail for Every Learner and Nobody Hears

**Status:** Verifying — the dev preview, promotion and the first day's log remain; due 2027-01-15
**Priority:** P2
**Date:** 2027-01-01

---

## Summary

When one of our pages sends something the server does not accept, the server refuses it and counts that as the visitor's mistake. Nobody is told. But learners type very little, and the forms check it first. So a refusal nearly always means that the page itself is wrong, and that its button fails for everyone who uses it that way. Two such buttons were live for over six months (BUG-403, BUG-406). The owner asked on 2027-01-01 for an alert.

Two independent challenges on 2027-01-01 changed the plan. The first led to one alert per request instead of two for all. The second found that some forms refuse before any reply exists, that two requests would have shared one email, and a smaller place for the code. A review of the built code then found that five refusals could hide a broken payment button.

Corrected 2027-01-02: step 1 does not go live by 2027-01-05. It changes the code behind Subscribe and adding a card, so its release needs the owner to try a payment on the dev preview first. Step 2 goes live with it.

Corrected 2027-01-02, after an independent review of step 2's code: some errors right after a purchase raised no alert, an alert whose count came late was lost, and text that the database cannot hold made a made-up request look like a failure of ours. Step 2 below includes the fixes. The review also led to BUG-418.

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
7. **A correct page is almost never refused.** The second challenge read all 25 server actions that the pages call. After BUG-415's fix and step 1's check of addresses, a few rare cases are left: a comment over 2,000 characters that a browser extension put into the report form, a browser tool that removes `Origin` from an exam's submission at zero, a hand-made address that names another of the learner's own sessions, and a tab from before the last release.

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

Option 1, in two steps. Each is a pull request of its own. They go live together.

**Step 1: refusals.**

1. **One place.** `createAction` must be given the request's name. A new request without one does not compile.
2. **What counts** is a `VALIDATION_ERROR` without a reason. So a refusal that a correct page can meet needs a reason: the changed card terms get one.
3. **The forms' own checks** report the same way, and so does the exam route when a request seems to come from another site. A trial that came without its end or signature is reported too.
4. **The alert's kind holds the request's name:** `page_request_refused.setBookmark`. So each request has its own six-hour cooldown and its own email.
5. **At most five of these emails go out in each six-hour window,** whatever the number of requests. Otherwise one account could send over a hundred a day, and use up most of the month's Sentry events. The three requests about paying do not count toward the five, so that others cannot hide them. If the database that holds the count is slow or down, each server counts its own five.
6. **Every refusal writes one warning to the log:** the request, our own message and the names of the refused fields. Never what was sent.
7. **The alert goes out only for a signed-in visitor,** read from the request by Clerk's `auth()`. Anyone can send a malformed request to a public page.
8. **The alert is sent after the reply** (Next's `after`), so the learner does not wait for it. If the sign-in check, `after`, the log or the alert fails, the reply stays as it was.
9. **Addresses.** The practice page with an address that is not an ID, and a question page with a slug that is too long, say that the page does not exist. A broken `attemptId` or `sessionId` in a question's address is ignored, and History's place stops at the last one the server takes.

**Step 2: failures.**

1. **What counts** is a reply that the log already calls an error. It counts for every visitor, signed in or not, because the fault is ours.
2. **The first one raises** `page_request_failed.<request>`. Production's log held no such error from 2026-12-08 to 2027-01-02, so even a single lost connection is worth an email. The plan used to wait for a second failure in a day. An independent challenge on 2027-01-02 showed why that is worse: a page that tries again by itself makes two out of one, and a button that is used once a day never gets to two.
3. **The limits are those of step 1:** one email for each request and five for all of them but the three about paying, in each six-hour window. These five are not the refusals' five, so that made-up requests cannot hide a failure. When the database does not answer, every request fails. Then one email goes out that names no request, `database_unavailable`. The server waits ten more seconds for the count, after the reply, and sends the request's own email if it still comes.
4. **A reply of ours that breaks our own check** becomes an internal error, and the log names the fields. Until then the learner reads "Invalid input" for it, though their request may have been carried out, and step 1's alert blames the page.
5. **Right after paying,** the page that Stripe sends a buyer back to can end in "Checkout failed", or in an error, although the purchase went through. When Stripe says that it did, both raise `completed_checkout_unconfirmed`. So does an error of ours before Stripe could be asked, because nobody then knows whether the visitor paid.
6. **Webhooks** that pass their signature check and then fail raise `webhook_failed.<provider>`. Nobody but the provider can send those. Two failures before that check count too, because they are ours: our limiter cannot count the request, or Resend's signing secret is missing. A wrong signature, or too many requests, raises nothing.
7. **Terms that always seem to have changed.** Subscribe and adding a card refuse terms that changed after the page showed them, and the page then shows the new ones. A page that always shows old terms would refuse everyone, and no test would notice: a stored page with a trial offer works for its first 50 minutes. So a second such refusal of the same learner within half an hour raises `page_shows_old_terms.<request>`. Two tabs that were both open since before the change can set it off too. That is rare, and the guide says so.
8. **History's Next.** Step 1 stops an address at the last place that the server reads. So for a learner with more than 10,020 answers or sessions, **Next** showed that same page again. It is no longer offered there.
9. **Text that the database cannot hold** is refused before any other code runs: a NUL character, or half of an emoji. Otherwise the database fails on a NUL character in seven requests, and on half an emoji when a session starts, and we would be blamed for a made-up request. The check sits in `createAction`, so a new request cannot forget it. None of our pages sends such text: History, which takes a tag from its address, leaves it out.

**Limits.**

- [Observability](../architecture/observability.md#operational-alerts) says that what any account can trip never alerts. This is an exception, because a real refusal means a broken page.
- Rules 4 and 5 bound the number of emails, so an alert can come hours late. The log has every refusal.
- Pages already open call the new code at once when a release replaces one that is more than 12 hours old (Skew Protection counts from a release's creation). If the new code asks for more than those pages send, it refuses them. So a stricter check must handle what older pages send for at least a day ([input compatibility](../guides/release/promote-to-production.md#input-compatibility)).
- A wrong webhook secret refuses every delivery of that provider, and only the log shows it. Anyone can send a wrong signature, so an alert that counts them would belong to whoever sends them. DEBT-561 looks for another way.
- A database that hangs, instead of refusing, outlasts the 30 seconds that a request may take. The server is then stopped before it can log or report.
- A learner whose email belongs to an old account gets a `CONFLICT` on every Subscribe (DEBT-502).
- A request that reaches no code of ours, such as one Next itself refuses, is not seen. Neither is a page that asks for something that is not there (`NOT_FOUND`), or that conflicts with what is stored (`CONFLICT`, such as marking a question outside an exam): a learner can meet most of those on a page that works. An exam submission that is not JSON cannot come from the exam page, and is not reported.

## Verification

- [x] Step 1. Tests that failed first: an alert for a refusal by the input check and by a use case; none for a refusal with a reason, for a visitor who is not signed in or for any other reply; and one each for two different requests, through the real Sentry library.
- [x] Step 1. No sixth email within six hours, also when the database does not answer. A refused payment still gets its own after the five. What was held back can go out in the next six hours.
- [x] Step 1. Each form's own check, and the exam route's, reports under the right name, with the report that it has in production. Turning any of them off fails a test.
- [x] Step 1. Each of the 32 requests, sent something wrong, reports its own name. When the sign-in check, `after` or the log fails, the report ends quietly, so the learner still gets the reply.
- [x] Step 1. In a full E2E run, the server log shows `page_request_refused` only for the three tests that send a bad ID on purpose, all from removing a bookmark.
- [ ] Step 1. On the dev preview, signed in, two different requests with a made-up ID write two warnings and raise two alerts, and a repeat raises none. After promotion, one on production, and the owner has the email.
- [x] Step 2. Tests that failed first: an alert for the first failure of a request, by whatever visitor; no sixth in a window, except about paying, and five of their own after five refusals; `database_unavailable` in place of them all when the database does not answer; and none for a refusal.
- [x] Step 2. A reply that breaks our own check reads "Internal error" and raises the alert of a failure, and so does a repeat of the same request.
- [x] Step 2. An alert when a purchase went through and its page failed, and none for a made-up or unfinished one. One for each provider whose signed webhook fails, and none for a wrong signature.
- [x] Step 2. Changed terms raise no alert the first time, nor for two learners once each, and one the second time for the same learner.
- [x] Step 2. The app's own routes and actions, against the real database: a request that fails, terms refused twice, and a webhook of each provider each count their alert. 75 planted mistakes, one at a time, all fail a test.
- [x] Step 2. What two rounds of review found, each with a test that failed first: an alert when the page after paying ends in any error of ours, also before Stripe is asked; one that still names what failed when the database counts it late, also behind a real lock, or when the email about the database cannot go out; a refusal, not a failure of ours, for text that Postgres cannot hold; and no alert for such text in History's address.
- [ ] Step 2. After its promotion, the log of the first day holds no alert that nobody can explain.

## Related

BUG-403, BUG-406 and BUG-415 are faults it would have shown. DEBT-560 catches them before a release. DEBT-505 built the alerts, and BUG-348 decided what an action logs.
