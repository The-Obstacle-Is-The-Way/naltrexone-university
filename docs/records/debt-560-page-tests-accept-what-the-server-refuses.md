# DEBT-560: Page Tests Accept What the Server Refuses

**Status:** Verifying — promotion remains; due 2027-01-15
**Priority:** P2
**Date:** 2027-01-01

---

## Summary

A page test clicks through a page in a real browser, with replies that the test makes up in place of the server. Those replies accept anything, and they come at once. So every test can pass while a button fails for each learner who presses it. Five faults were live that way. The owner asked on 2027-01-01 whether our tests are arranged as good engineers would arrange them, or are fragile.

The answer: they are sound below the page and in the real app, with one hole between the two. Almost every test stopped at the line between page and server.

## Evidence

1. **Five faults that the page tests hid,** found between 2026-12-31 and 2027-01-01:

   | Fault | What the made-up replies hid |
   |---|---|
   | BUG-403: rating a reopened question | an ID the server refuses |
   | BUG-406: a report without details | an empty value the server refused |
   | BUG-415: feedback on an answer given outside the session | a pair of IDs the server refuses |
   | BUG-412: an exam's last answer waits | Next sends a page's requests one at a time |
   | BUG-417: buttons wait for background reads | the same, and a real reply takes time |

2. **Planted mistakes.** A second agent put 22 mistakes between page and server into the code of #1937, one at a time: a field renamed, a rule added or a reason lost on one side only. The compiler, the unit tests and the page tests noticed 6. By reading, an end-to-end test would have noticed 10 more, and nothing the other 6. Nothing noticed BUG-415 either, which was live. Tests that failed only because they repeat the changed line do not count.
3. **Paths that no page test walked.** Pages reach the server in 33 ways: 25 actions, 7 forms and the submission of an exam at zero. Page tests carried 6 of them as far as the real code, and only end-to-end tests 24. Nothing carried three: marking an exam question, abandoning a session, and managing billing from Pricing.
4. **The compiler did not help with requests.** Each of the 25 actions took `unknown`, so the page could pass it anything. A form posts `FormData`, which has no types either. Only replies had types: a field renamed there did not compile.

## Impact

A learner finds the fault, not a test. The first three faults lost ratings and reports for over six months.

## Options

1. **Check what page tests send against the server's own input rules.** Cheap, and a test has to do nothing for it. It sees each request that goes through the page's own action modules. It does not see a request function that a test hands to a hook itself, a form, or what a use case refuses, as in BUG-415.
2. **Run page tests on an in-memory server:** the real controllers and use cases over the maintained fakes, with requests queued as Next queues them. It catches all five kinds. Someone has to write a test for each path.
3. **Give each request the type its server function expects.** Then a page that sends something else does not compile. It sees types, not rules: an ID is a string to it, whatever is in it.
4. **Test pages only end to end.** That is the real thing, but each test needs a build, a database and the one shared Clerk test user, and it cannot easily hold a reply back or lose one.
5. **Replace every made-up reply.** They are still right for an error, or an order of replies, that the in-memory server cannot give.

This is the usual advice. Google's [Software Engineering at Google](https://abseil.io/resources/swe-book/html/ch13.html) prefers the real code, then a maintained fake, then made-up replies, with larger tests beside them. Martin Fowler asks for [contract tests](https://martinfowler.com/bliki/ContractTest.html) that compare a stand-in with the real thing. [tRPC](https://trpc.io/docs/quickstart) gives a page its types from the server, and the server still checks each request.

## Resolution (decided)

Options 1, 2 and 3, with a few end-to-end tests.

1. Done here: `tests/shared/refused-page-requests.ts` runs after every browser test, and fails it if the server would refuse a request that went through the action modules.
2. Done here: `createInMemoryServer` and `PageShell`, in `app/(app)/app/shared/`. A request that the server refuses fails the test, unless the test expects it. `app/(app)/app/learner-paths.browser.spec.tsx` carries each of the 25 actions, and the submission of an exam at zero, to the real controller. It fails when a new one has no path. It shows that the server takes the request, not that the page understands the reply. The form on Bookmarks has its own test. `.claude/rules/testing-browser.md` says when a test should use this server, and what it never does.
3. Done here: two end-to-end tests that Next really does what `PageShell` imitates (`tests/e2e/exam-timing.spec.ts`). It sends one request at a time, and after a link it no longer waits for the one on its way.
4. Done in a later pull request:
   - **The types of option 3.** `createAction` takes each request's type from its own input check. Leaving out a field that is always required, or sending a value of the wrong type, no longer compiles. A wrong name for an optional field still can, where a request is typed by hand, spread, or returned from a callback.
   - **The forms for paying and for managing billing.** `app/payment-forms.browser.spec.tsx` carries each to the real code, as far as the payment provider. It gives each form its action itself, so it does not show that a page gives its form the right one.
5. DEBT-559's alert reports a refusal that the tests still miss. It does not see a wrong reply that looks right, such as the two swapped counts named below.

## Verification

- [x] The check fails a test whose page sends what the server refuses, also when the test clears its replies before the check runs.
- [x] With BUG-403, BUG-406 or BUG-415 put back, a test on the in-memory server fails.
- [x] On the code before BUG-417's fix, both end-to-end tests fail, and so do nine of that record's first ten page tests on this server.
- [x] The 22 mistakes, planted again: 18 are noticed before an end-to-end run. Seven others, planted to check that the tests do not only fit the first 22: all seven, where three were before.
- [x] A second reviewer planted 11 more, and nothing noticed three. Two of those now fail a test: a reply that Next would not send, and a route that answers a refusal with an error status. The third still passes: the counts of two statuses (Unanswered, Incorrect) swapped on the server, because the fakes ignore that filter.
- [x] A refusal fails the test also when its reply is held back, or comes after the test's last step.
- [x] Step 4: the last four are noticed too. An order that History offers and the server no longer takes does not compile. The payment forms' tests notice the three in paying.
- [ ] The promotion that ships step 4.

## Related

DEBT-472 and [ADR-025](../adr/adr-025-test-doubles-by-shape-or-behaviour.md) set the rules for stand-ins below the page. DEBT-556 and DEBT-540 cover other gaps.
