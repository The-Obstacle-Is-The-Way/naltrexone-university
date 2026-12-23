# DEBT-414: Renewal-Law Gaps and Legal Review Before Paid Launch

**Status:** Open — F19b's trial dates, F19a's annual reminder; F21's tag on a real email, due 2027-01-12; owner, counsel and tax items remain
**Priority:** P1
**Date:** 2026-06-10

---

> An engineering and evidence record by non-lawyers, not legal advice. The shipped decisions are in [ADR-027](../adr/adr-027-free-trial-renewal-consent-and-notices.md). The published texts are the [Terms](../policies/legal/terms-of-service.md) and the [Privacy Policy](../policies/legal/privacy-policy.md).

## Summary

The Privacy Policy and Terms are public, and the owner adopted the New York SHIELD program on 2026-08-27. The renewal-consent and notice work the owner authorized on 2026-09-27 has shipped (ADR-027). What remains:
- engineering: the F19a and F19b builds decided on 2026-11-21;
- one production check: the first report on an email sent after F21's release carries its tag;
- Massachusetts' other notice rules (F19c, F19d);
- the owner's evidence tasks;
- counsel's questions Q1–Q6 and Q8, and the tax question Q7.

Existing subscribers' prices stay frozen until the parked price-change machinery ships.

## Evidence

- **Shipped, in production.** F01, F02, F03a and F03b, F04, F05, F06, F07's three parts (revalidation, the `accepted` status, the signed Resend webhook), F15a–c, F21 and F23. The 2026-09-16 copy and procedure fixes covered F08, F09, F11–F14, F16 and F18. The revised Privacy copy was verified in production on 2026-09-17.
- **F21, before its fix.** Dispatch claims the row, sends, and only then stores Resend's email ID (`execute`, then `persistOutcome`, in `src/application/use-cases/dispatch-renewal-notice-delivery.ts`). `recordProviderOutcome` found a row only by that ID (`src/adapters/repositories/drizzle-renewal-notice-delivery-repository.ts`), so it answered `'unknown'` to a report that arrived first. The controller discards that answer and the route answers 200, so Resend does not retry. When the send's response was lost, the ID was never stored, and no report on that email could match, however late it came.
- **F21, found on the branch.** After a wrong no-send confirmation, the first email's bounce could win while the second was in flight. The second bounce then got a 200 but its ID was forgotten. Requeue within 24 hours returned the second failed email as `accepted`. A refusal on the retry exposed the same loss in another order. The first email's bounce was ignored and an out-of-order delivery on that email canceled the retry. Both cases reproduced on Postgres. A constructed report with one notice's email ID and another's tag also changed both rows. No normal send was found that generates such a mismatch.
- **Resend's reports carry the tags** (checked 2026-12-22). Its pages for [`email.delivered`](https://resend.com/docs/webhooks/emails/delivered), `email.bounced`, `email.failed` and `email.suppressed` each show `data.tags` as an object of name to value, as the installed SDK types it (`BaseEmailEventData`, `resend` 6.43.0). A tag's name and value each take up to 256 ASCII letters, digits, underscores or dashes, so a row ID fits. The docs say nothing about the order of a report and the send's own response.
- **F07's webhook.** On 2026-10-24 the owner created the Resend webhook with the four events the controller maps, and set `RESEND_WEBHOOK_SECRET` for Production. An unsigned POST then answered 400, not 503. Read on 2026-12-22, with the owner's OK and in their signed-in browser, for the three emails in Resend's webhook log, all acknowledgments: the trial and the purchase of 2026-11-24 (19:57 and 20:18 UTC) and the trial of 2026-11-28 (02:30 UTC). The log shows one `email.delivered` for each, answered 200 on the first attempt, within about two seconds of the send. In the production database each notice reads `delivered` after one attempt.
- **Massachusetts, 940 CMR 38.05, enforced since 2025-09-02.**
  - (4): a term over 31 days needs a notice 5–30 calendar days before the cancellation deadline. Our reminders start 39 days out and stop at 30 (`RENEWAL_NOTICE_MINIMUM_DAYS`, `src/application/shared/renewal-notice-schedule.ts:6`), so they reach that window at most on its 30-day edge.
  - (6): a monthly plan needs a notice of each charge's amount and how to cancel, or compliant advance notice. The Attorney General's January 2026 guidance accepts a compliant receipt.
  - (1): the trial copy must show the calendar dates of cancellation and charge, with a time zone. It gives relative days.
  - (5): sets the notice medium.
  - Ruled out on 2026-10-07: Stripe's upcoming-renewal email as the notice. It goes to Stripe's unsynced copy of the address, and we cannot evidence its content or delivery (DEBT-511).
- **Stripe receipts.** On 2026-08-13 the owner turned on successful-payment and refund receipts. The same check found that Stripe's public support address is the owner's residential address, and its support phone the owner's personal number. Both can appear on receipts.
- **Provider templates (F08).** The 2026-08-13 inventory names the enabled Clerk and Stripe templates but keeps no subject or body. Clerk's Invitation can solicit a purchase, so its classification depends on its content and recipient.

The full history is in git at `34d9aea0`: the implementation spec, the stage reviews, the 2026-09-16 review with its statute tables, and the remediation log.

## Impact

- **F21, before its fix.** A failure report that beat the email-ID write left a notice `accepted`. It counted as sent, so a reminder's missed-deadline alert never fired. An early delivery report was lost the same way, leaving the row `accepted` rather than `delivered`. That window is normally milliseconds, and no case has been seen. After a lost response it never closed: the notice sat in `outcome_unknown`, and an operator had to work out in Resend's dashboard what the dropped report had said. For a reminder that had in fact arrived, the missed-deadline alert was then false.
- **F07.** Delivery reports are proven in production. No real bounce, failure or suppression has been seen there, so those are proven only by tests.
- **Massachusetts.** No annual notice lands in the 5–30-day window. Monthly plans rely on an unchecked Stripe receipt. The trial copy lacks calendar dates.
- **Counsel and tax.** Without answers first, paid acquisition and the first taxable sale go ahead on non-lawyer analysis.

## Options

For F21, the early failure report:
1. **Tag each send with its delivery row's ID** (decided 2026-10-06, kept 2026-11-15). Every report carries the send's tags, so the webhook can match one by its tag before the email ID is stored.
2. **A retryable webhook response** (rejected 2026-10-06). It still loses an early delivery report.
3. **A durable inbox of unmatched reports** (rejected 2026-10-06). It would store outcomes for unrelated mail.
4. **Accept the gap** (rejected 2026-11-15 by the reviewing session, at the owner's delegation). A suppression is decided without contacting the recipient's server, so its report can be the fastest. A crash between the send and the ID write is already covered: it ends in `outcome_unknown`, the daily job quarantines a claim stale for 15 minutes and raises its alert (`src/application/use-cases/send-due-renewal-notices.ts:200-221`). An early failure report is not covered.

## Resolution (decided)

**Engineering: F21 (P4).** Option 1, built 2026-12-22 in the pull request that settled its design. ADR-027's decision 8 has the lasting rules. The reasons and limits:
- **One tag, the same on every attempt.** A tag per attempt would name the attempt, but it would change the request under the row's idempotency key, which every attempt shares (`getRenewalNoticeProviderIdempotencyKey`). For 24 hours Resend answers a key reused with a changed request with 409 `invalid_idempotent_request`, which the gateway treats as terminal, and its docs do not say whether a refused request holds its key.
- **The requeue audit tells a replaced send apart.** The row's tag also matches a send that a requeue replaced. Each new audit entry keeps the email ID the requeue cleared, so a late report on that email changes nothing. `requeue_audit` is JSON, so there is no migration.
- **One statement matches by email ID or by tag.** Looking by ID and then by tag would leave a gap for dispatch to store the ID between them, which is this defect again. In one, a report that meets dispatch's uncommitted write waits for it, and Postgres checks the row again as committed.
- **What a tagged report settles.** A stored email ID takes precedence over a conflicting tag. The tag can settle a previously claimed row with no stored email ID. After a requeue, a tagged failure that meets another email's outcome or a refusal adds its ID to `otherFailedProviderEventIds` in the latest audit entry. It leaves the outcome, any scheduled retry and the operator's evidence in place. Concurrent copies add that ID once. A requeue that would overwrite new evidence fails.
- **Replay.** A report on an ID in either audit field leaves the outcome alone. If Resend returns that ID to dispatch, the notice goes back to `terminal_failure` with an alert. An operator cannot confirm no send on a row with a stored email ID.
- **Limits and recovery.**
  - *Release and rollback.* An older untagged email still matches by stored ID. Without that ID its report cannot settle the row. A change of build can also change the request under a key still in use, resulting in a 409. An older webhook can acknowledge an early failure without recording it or alerting, and an older requeue can lose the email ID. The [requeue guide](../guides/operations/requeue-renewal-notice.md#rollback-and-recovery) covers the pause and reconciliation across versions.
  - *A wrong no-send confirmation.* A lost email's ID may be absent from the audit. Its failure can still stop a queued, processing or unknown notice and raise an alert. If dispatch then sees a different acceptance for that attempt, it keeps the failure, logs both IDs and alerts. The six-hour cooldown usually folds the second alert into the first. If the other email's failure report never reaches the app or lacks a usable tag and stored ID, its failure is unknown. A premature requeue can then replay that email as `accepted` without a new alert. Check all matching sends and wait from the latest acceptance as the guide directs. A local claim time cannot prove when the provider's key expires.
  - *A quota refusal.* Resend's `email.failed` page lists quota limits among its causes, and its docs do not say whether a refused request also sends that report. If one does and arrives before the refusal, the notice stops with an alert instead of retrying by itself.
- **Tests, red first.** One contract runs on the fake and on real Postgres (`tests/shared/renewal-notice-provider-report-contract.ts`). Postgres alone runs both orders of a report meeting dispatch or requeue and two concurrent copies of a second bounce. Dispatch, the gateway, the controller and the signed webhook route have their own.

**Owner, counsel and tax.** Each item names who decides, when, and what closes it.
- **F21's tag in production.** The owner, or a session with the owner's OK to read Resend's webhook log and that notice's row. By 2027-01-12, on the first email sent after F21's release: the next trial or sale. If none has gone out by then, the owner starts a no-card trial for it. Done when the report's `tags` hold the row's ID as `renewal_notice_delivery_id` and the row reads `delivered` or `terminal_failure`. F07's own check passed on 2026-12-22.
- **F19a, Massachusetts' annual notice.** **Decided 2026-11-21 at the owner's delegation: build it, whatever counsel's Q1 answers,** before 39 days ahead of the first live annual renewal. [940 CMR 38.05(4)](https://www.mass.gov/doc/940-cmr-38-unfair-and-deceptive-fees/download) requires a written notice no more than 30 and no fewer than 5 calendar days before the cancellation deadline for a negative option over 31 days. The existing reminder is queued once a renewal is within 39 days (`src/adapters/jobs/send-due-renewal-notices.ts:64`), normally before that window opens. The fix: our own reminder about 25 days before the cancellation deadline (the renewal instant), with its own send-by constant beside `RENEWAL_NOTICE_MINIMUM_DAYS` (`src/application/shared/renewal-notice-schedule.ts:6`) and its own missed-deadline alert. The 39-to-30-day reminder stays. The new reminder needs a new `renewal_notice_kind` value, which is a migration: the scheduled-notice unique index keys on kind, subscription, renewal instant, disclosure version and destination (`db/schema.ts:494-507`), and `anniversary_reminder` is the monthly plan's yearly reminder.
- **F19b, calendar dates in the trial copy.** **Decided 2026-11-21 at the owner's delegation: build it before the first live sale,** with the time zone, as a new disclosure version. 940 CMR 38.05(1)(d)–(e) require, before a trial offer is accepted, the calendar date by which to cancel and the date of the first charge. It changes consent evidence, so its pull request merges only on the owner's explicit instruction (DEBT-478, ADR-027); the owner approved building it on 2026-11-22, after seeing this decision summarized. Done when it ships.
- **F19c, Massachusetts' per-charge notice.** The owner, with counsel's Q1. Before the first live sale (set 2026-10-19). Check DEBT-501 item 7's live receipt for the amount charged and how to cancel. Then the owner accepts it as the notice, or our own per-charge notice ships before the first live monthly charge. *2026-11-24:* the specimen exists. DEBT-501 item 7's live receipt shows the amount ("$29.00 … Amount paid $29.00") and how to cancel ("Manage your subscription … if you would like to update or cancel"). The owner decides with counsel's Q1.
- **F19d, the notice medium.** Counsel, with Q1. Done when counsel picks (5)'s route: a medium substantially like the online signup, or a recorded, affirmative choice of email.
- **Support address and phone.** Owner. Recorded on 2026-08-13 as "before scale"; **decided 2026-11-21 at the owner's delegation: before the first live sale,** since the first live receipt would show them. [Stripe's receipts page](https://docs.stripe.com/receipts) lists the support address and email, not the phone, among what receipts always require. [Stripe's screening of mail-receiving addresses](https://support.stripe.com/questions/physical-presence-requirement-faq) covers only the business and representative addresses, on US accounts with Issuing, Treasury or Opal, so it does not reach the public support address. Done when Stripe's public details show a commercial mail-receiving address and a business line. That is an edit to Stripe's public details, which the Stripe integration doc's Checkout Rules treat as release-blocking because they carry the Terms and Privacy URLs, so both are rechecked after the edit.
- **Support mailbox coverage.** **Decided 2026-11-21 at the owner's delegation,** and added as § 5 of `docs/policies/security/support-cancellation-procedure.md`: the support coordinator, the owner, covers the mailbox, and an always-on auto-reply acknowledges each email and links the Billing page, where a subscriber can cancel at once. No one else covers it: while the owner is away, § 5 lets § 1's one-business-day step wait for their return. The procedure's § 3, adopted 2026-09-28, still dates a verified request from when it was received and refunds a renewal charged after it. So an emailed request can still meet a renewal while the owner is away, and each renewal charged after it is refunded rather than prevented; § 1 then cancels immediately, not at the end of the new period. Done when the owner turns the auto-reply on.
- **F08, template specimens.** Owner, before counsel's review. Done when each enabled Clerk and Stripe template has its sanitized subject and body, purpose, trigger and recipient relationship kept, and Invitation is reclassified or its use restricted.
- **F14, entity and threshold facts.** Owner, before counsel's review, then at each annual program review. Done when the merchant's legal identity, any assumed-name filing and other businesses are verified privately, and revenue and state-consumer counts are recorded. The Workspace label "John H Jung MD LLC" is not evidence of an LLC.
- **F09 and F12, incident channel and stores.** Owner. Before relying on electronic breach notice, or before first storing affected-person data. Done when the channel tabletop is repeated, and the Apple Notes/iCloud and Bitwarden reviews are documented ([incident procedure](../policies/security/incident-response-and-breach-notification.md), 2026-09-16 supplement).
- **Q1–Q6.** Counsel: a fixed-fee New York consumer-protection attorney, engaged before the first live sale (decided 2026-11-21 at the owner's delegation). Answers before the first paid acquisition, or earlier if accepting a consumer contract requires it (#902). Done when written answers are recorded. A Terms change ships as a new `TERMS_VERSION` and hash, keeps the old accepted text, updates the disclosure, consent and acknowledgment evidence, and follows the notice or assent process. No frozen text is replaced in place.
- **Q7.** A New York sales-tax adviser (decided 2026-11-21 at the owner's delegation). Before the first taxable charge, and so before the first live sale. Two 2020 advisory opinions found online course subscriptions (TSB-A-20(18)S) and online courses (TSB-A-20(33)S) not taxable; each binds only its petitioner, so a written opinion is still needed. Done when the classification and any registration are recorded.
- **Q8.** IP counsel. Before paid launch. Done when the answers are recorded.
- **Price-change machinery.** Owner. Parked on 2026-08-06. Before planning or announcing the first change to an existing subscriber's price or material terms, build it with its notice, consent, claim, reconciliation and audit tests (design in git at `34d9aea0`, § 7). Until then no existing subscriber's price changes (ADR-027). The design must also show changed renewal terms in at least 12-point bold (North Carolina § 75-41(a)(4)).

**Questions for counsel.** Hand over this record, the 2026-09-16 review at `34d9aea0`, the frozen Terms (`TERMS_VERSION` `2026-08-09`), and specimens of checkout, the add-card dialog, the portal and the notices.
1. **Assent.** Do the separate opt-in, bold terms, acknowledgment and versioned ledger make assent enforceable for physicians buying their own exam preparation (VT § 2454a; CA § 17602(a)(4), (6))? It includes whether Massachusetts applies (F19), and Wisconsin § 134.49's signed disclosure for business contracts (F20). Link is off in live mode since 2026-11-28 (DEBT-501 item 7). If it is turned back on, this also asks whether the add-card consent, which says "card", covers Link funding renewals from a bank account.
2. **Clinical disclaimer.** Should Terms § 3 delete or qualify "verify anything you rely on clinically"?
3. **Warranties, cap and refunds.** Should §§ 9–10 preserve the service and refund promises and statutory remedies? What should the cap be for a former payer whose twelve-month paid amount is zero?
4. **Venue.** Is § 11's New York forum enforceable? Which urgent-relief, limitations and statutory exceptions must its 30-day wait before a claim carry?
5. **Changes (F10).** How should § 7's feature changes, § 4's notice promise and § 13's continued-use assent be reconciled? Which non-price changes need renewed assent?
6. **Cancellation and deletion (F16).** Is period-end, non-refundable cancellation permissible nationwide? What warning should come before a deletion that ends prepaid access? Also:
   - does an emailed cancellation take effect when received (F04)?
   - what is the remedy for a missed statutory notice deadline (F01, F07)?
   - which renewal is the yearly one for a monthly plan (F02)?
7. **New York sales tax.** Is the subscription taxable prewritten software, an information service, or exempt education? Which registration must come before the first taxable sale?
8. **Intellectual property (added 2026-10-12).** AI agents wrote most of the code, and the question-drafting instructions (`content/drafts/questions/AGENTS.md`) address agents. The owner states the human authorship to counsel. What does the "All rights reserved" `LICENSE` protect? Should the question bank be registered, as text or as a compilation, before paid launch, for 17 U.S.C. § 412 remedies? Should "Addiction Boards" be registered as a trademark? Until a recorded source-rights review supports one, the Terms make no claim that every item is original or licensed (Terms decisions table).

**Standing owner rulings, until they have another home.**
- **2026-08-10, CAN-SPAM.** Email stays transactional until the owner decides otherwise. Classify each new template before it ships, and keep marketing out of required notices. A postal address and an opt-out come before any marketing email (#772).
- **2026-09-16.** The owner read the Terms in full and asked for no changes.

**Standing rules, until they have another home.** The Stripe rules moved to `docs/architecture/integrations/stripe.md` on 2026-11-15. The first three below belong in owner-adopted policy, so they move only with the owner's OK. The last moves with the next code change to its file.
- **Support log and refunds (F04, F14, F16).**
  - Keep a private log of each cancellation, privacy or refund request: when it arrived, the account match, the action, its basis and cutoff, and the confirmation.
  - Where the person has lost access to the account's email, accept proportionate alternative proof. Account recovery must not become an obstacle to cancelling.
  - On discontinuing the service, or terminating a subscriber without cause, refund the unused paid period from the actual end time. Apply any more favorable mandatory remedy, such as Delaware § 2735(c), and escalate a disputed tax or partial-day calculation.

  Proposed home: the support cancellation procedure.
- **Privacy copy.** A change to any practice the Privacy Policy states needs a Privacy Policy review in the same change. Never publish an absolute claim, such as "CCPA compliant" or "all state laws covered", that practice could contradict. Proposed home: the Privacy Policy's maintenance note, or the security program.
- **Annual state-law checklist (the old § 10).** At each annual review, and before a material data, pricing or geographic change, record:
  - revenue and state-consumer counts;
  - sale, share and targeted-advertising status;
  - sensitive and health data;
  - automated-decision use;
  - provider and cookie changes;
  - which notices, opt-outs or assessments are now required.

  Proposed home: the information security program's annual review.
- **`/privacy(.*)` and `/terms(.*)` are public by prefix** in `PUBLIC_ROUTE_PATTERNS` (accepted 2026-08-05). A new route under either must tighten the pattern or add a boundary test. Proposed home: a comment in `lib/public-routes.ts`.

## Verification

- [x] F21 is built, with its red tests.
- [x] F21 is promoted to `main`: #1883, in #1890 on 2026-12-23.
- [x] F07: Resend's log shows a 200 for a real report, and its notice's row reads `delivered`. Read 2026-12-22 for three emails, as Evidence records.
- [ ] The first report on an email sent after F21's release carries the row's ID in its `tags`, and that notice's row is settled.
- [ ] F19a and F19b are built. F19c is decided, and built if decided. F19d is answered.
- [ ] The support address and phone are replaced.
- [ ] F08's specimens and F14's facts are recorded.
- [ ] Q1–Q6 and Q8 are answered by counsel, and Q7 by a tax adviser.
- [ ] The support mailbox's auto-reply is on.
- [ ] At closing, the conditional items (F09 and F12, the price-change machinery) become Waiting rows with their triggers, and the standing rulings and rules move to their homes.

## Related

- ADR-027: the shipped decisions and counsel's open questions.
- BUG-364: carried F22 (a trial cancelled in the portal is still offered "Add a card"). Both closed on 2026-11-24, after the owner's live trial check.
- BUG-377 and DEBT-505: an operational alert reaching the owner. Before 2026-11-15 this record held that as an open limit.
- DEBT-501 item 7: the live purchase. It supplies F19c's specimen.
- DEBT-511: notices go to the address Clerk verifies.
- GitHub issues: #902 (counsel), #903 (engineering and evidence), #1543 (the Resend webhook, closed), #1544 (F19a and F19b), #772 (marketing email).
- [Support cancellation procedure](../policies/security/support-cancellation-procedure.md) and the [requeue guide](../guides/operations/requeue-renewal-notice.md).

Corrected 2026-11-15: rewritten as a live record of the open items. The finished build history is in git at `34d9aea0`: the spec, the stage reviews, the 2026-09-16 review tables, the remediation log and the earlier Corrected lines. Retitled from "Public Legal Pages, Renewal Consent, and Security-Program Closure". F22 moves to BUG-364, and the operator-alert limit to BUG-377 and DEBT-505. F23 is done, and so is the Georgia retrieval: ADR-027 cites the official code PDF (288ba0cf). F21's line references are updated, and its option to accept the gap is rejected. The Stripe public-details and out-of-band Session rules move to the Stripe integration doc. ADR-027's citations of this record's § 5 and § 7 refer to the text at `34d9aea0`.

Corrected 2026-11-21: F21's tag stays the row ID. The record names the superseded-send case and the idempotency-key replay a per-attempt tag would break, for F21's design to settle. Its early-report tests now state dispatch's result, and a late report for a superseded send is tested, including one arriving after the next claim. The replay constraint holds only inside Resend's 24-hour key window (#1704 and #1716 reviews).

Corrected 2026-11-21: decided at the owner's delegation to build F19a and F19b, to replace the support address and phone and engage counsel and a New York sales-tax adviser before the first live sale, and how the support mailbox is covered; the Summary and DEBT-501 item 7's Related line follow, since item 7 no longer starts F19a's decision.

Corrected 2026-11-22: the replay constraint covers only a send Resend accepted; the requeue guide requeues promptly only once no send is confirmed (#1716 review).

Corrected 2026-11-22: F19b cites the owner's 2026-11-22 approval to build it, and its pull request still needs the owner's explicit merge instruction; the support address overrides the 2026-08-13 "before scale" and is release-blocking; the mailbox decision states that no one covers it while the owner is away, with § 3's refund as the remedy; § 1 cancels immediately when a request is processed after its period ends (#1722 review).

Corrected 2026-11-28: Link is off in live mode (DEBT-501 item 7), so Q1's Link question applies only if it is turned back on.

Corrected 2026-12-22: F21's claims were checked against the code and Resend's docs, its design settled, challenged by a second agent, and built. The loss was not only milliseconds wide: after a lost response no report could ever match. A replaced send is told apart by the email ID kept in the requeue audit, not by a per-attempt tag. The challenge added the requeue cases, the replay of a failed email and the limits. F07 waited for a first real email that had already been sent; its check was then made and passed, so only F21's tag remains to be seen in production. Line numbers in F21's text became names. The pull request's review added the alert for an accepted second email behind the first one's failure, and stopped a requeue from clearing an email ID it had not read.

Corrected 2026-12-22: the final challenge reproduced the second failed email's replay, a bounce followed by an out-of-order delivery after a refusal, and a conflicting tag. The audit now preserves those failed IDs, and the release instructions cover reports an older webhook can lose without an alert.
