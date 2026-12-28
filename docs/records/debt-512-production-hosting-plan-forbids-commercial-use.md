# DEBT-512: Recheck Hobby Workarounds After the Move to Vercel Pro

**Status:** In Progress — Pro limits, detection and TEST traffic verified, ready to close
**Priority:** P3
**Date:** 2026-10-08

---

## Summary

The owner moved production from Hobby to Pro on 2026-12-22 after a CPU pause, before the first live sale. [Vercel's terms § 4](https://vercel.com/legal/terms) restrict Hobby to personal or noncommercial use. The record originally treated offering paid subscriptions as commercial. The [current fair-use page](https://vercel.com/docs/limits/fair-use-guidelines) lists usage allowances. As of December 28 it no longer supplies the cited examples about payment or advertising.

Recheck the workarounds for Hobby’s limits in the code and guides. The [five decisions](../business/README.md#five-decisions-after-the-vercel-upgrade) were made on 2026-12-23. The owner will [review the project pause before the first live sale](../business/README.md#before-the-first-live-sale). Web Analytics passed its production check the same day.

## Evidence

- **The plan.** Vercel's API reported the team's billing plan as `hobby`, active, on 2026-10-08 and again on 2026-11-15, and as `pro`, active, on 2026-12-22. The Pro period starts 2026-12-22T01:53:20Z.
- **The pause.** Vercel paused the team at 2026-12-17T19:17:44Z, naming function CPU time as the exceeded limit. The home page answered 402 when a session loaded it on 2026-12-21. The upgrade lifted the pause within minutes. DEBT-548 covers why no alarm named it.
- **Limits checked 2026-12-28.** The CLI listed Pro. [Runtime logs](https://vercel.com/docs/logs/runtime#limits) last one day on Pro, up to 30 days with Observability Plus, searchable in spans of up to 14 consecutive days. This project returned logs 42 hours old on December 23 and December 6 entries on December 28. [Legacy Cron Jobs](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing) have per-minute scheduling on Pro. A job can run every minute. Hobby allows once a day within the UTC hour. The December 22 runs started 34 and 20 seconds into their minutes and the 08:00 run was still visible at 10:13 UTC. A [failed invocation gets no automatic retry](https://vercel.com/docs/schedules/cron-jobs/manage-cron-jobs). On each day from December 22–28 the production request log timed both cron requests within their scheduled minutes. All 14 returned 200. Those responses alone cannot prove delivery or row outcomes. No migration to [Schedules](https://vercel.com/docs/schedules) here.
- **Firewall and budgets.** Standard Pro allows [40 custom rules](https://vercel.com/docs/vercel-firewall/vercel-waf/usage-and-pricing), [up to 40 rate limits](https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting) within that total. On December 28 the CLI showed one published custom rule, the handshake limit of 30 per IP per minute, and no draft. Both [budgets](../architecture/environments.md#vercel-skew-protection-analytics-and-budgets) read active, the $20 team budget notifying only and the $200 project budget pausing at 100%. [Budget checks are periodic](https://vercel.com/docs/spend-management), so spending can overshoot.
- **Earlier ruling.** DEBT-464 recorded the Hobby terms on 2026-08-10. On August 11 the owner accepted the risk until the first real users.

## CPU evidence

The historical receipt is **3.99 of 4 hours, November 18 through December 17 UTC**. [Active CPU includes Routing Middleware](https://vercel.com/docs/functions/usage-and-pricing). Hobby includes four hours, Pro bills usage against credit and then on demand. On December 28, `vercel metrics` refused a start more than 31 days back. **November 18–27 cannot be reconstructed.** Do not attribute or estimate those ten days, or treat a metrics sum as a billing reconciliation.

- **Measured November 28 through December 17 UTC.** Sums of `vercel.function_invocation.function_cpu_time_ms` and `vercel.middleware_invocation.function_cpu_time_ms`, grouped by project and environment, matched the saved breakdown to rounding. One project showed usage. Of 4,689 seconds (1.30 hours), functions used 3,084 and middleware 1,605. Preview used 68% (1,979 + 1,215 seconds), production 32% (1,105 + 391). Components are rounded separately.
- **Preview.** The dev alias's Stripe webhook used 1,595 function seconds in 7,765 calls. 7,763 Stripe user-agent POSTs returned 200 and two curl POSTs returned 400. Middleware for that path used another 868 seconds. This is the cost of that middleware path, not a savings estimate.
- **Attribution.** One enabled Stripe TEST endpoint targets that dev route. Among 7,257 [retained TEST events](https://docs.stripe.com/api/events/list) of its subscribed types starting November 28 at 19:52 UTC through December 17, 2,075 carried the CI owner pattern and 195 the provider contract's marker on the object or invoice subscription details. See `.github/workflows/ci.yml`, `tests/e2e/helpers/seed-test-user.ts` and `tests/integration/stripe-checkout-client-contract.integration.test.ts:54–62`. That endpoint predates the sample. All returned zero pending webhooks. Stripe’s `delivery_success=false` filter found no pending or failed events of those types in the sample. December 6–17 dev logs show 3,629 distinct requests skipped for an E2E owner mismatch (`stripe-webhook-controller.ts:1117–1126`). This confirms test traffic and work even on skipped deliveries. The skip log lacks an event ID. Assigning individual CPU seconds or every call to a suite would be inference. A 200 by itself does not establish a subscription write.
- **Production home.** Vercel grouped 739 function seconds in 1,381 invocations under this route, 665 seconds on cold starts. Filtering also by request path `/` leaves 1,357 invocations and 731 seconds. An iPhone Safari user-agent string accounted for 356 invocations and 208 seconds, HeadlessChrome for 59 and 78, curl for 59 and 28. Of 300 CDN requests with the iPhone string, 204 returned 200 from networks labeled Tencent and 96 were redirects without a network label. Of 1,253 incoming requests for `/`, 911 matched all 1,357 function invocations by request ID. The 890 GETs marked `pprState=resuming` matched a function POST each and another GET for 446. The remaining 21 were HEADs matched to function GETs. There were no incoming POSTs among the matches. Of 58 verified bot requests, including Googlebot and Bingbot, 33 matched 55 invocations and 29.47 CPU seconds. See [the measurement method](../architecture/observability.md#attributing-vercel-cpu). User agents alone do not identify operators or prove human traffic. No Sentry uptime agent appears in these invocations. **Later**, December 23 00:00 to December 28 18:00 UTC, the CDN recorded 1,453 Sentry uptime GETs at `/`. The function route recorded 1,810 invocations and 170 seconds under that agent. DEBT-548's monitor postdates the pause.

## Impact

The guides still give operators Hobby timings. A daily check may be late or fail even with per-minute scheduling. The measured preview traffic makes unnecessary work on the delivery path worth removing. The home page renders account-specific navigation and a call to action (`app/page.tsx:13–14`, `components/marketing/marketing-home.tsx:296–306`, `components/marketing/marketing-layout.tsx:166–167`, `components/auth-nav.tsx:50–57` and `components/get-started-cta.tsx:33–45`). Do not cache it across users or turn down monitoring based on a user-agent string.

## Resolution (decided)

**Decided by the owner (2026-10-09):** keep the Hobby plan until the first live sale, then move production to Pro. The pause brought the move forward to 2026-12-22.

- Correct the daily 08:00 and 09:00 UTC expectations in `docs/architecture/environments.md:270`, ADR-027 (dated amendment), `scripts/operations/requeue-renewal-notice.ts:154` and the requeue guide steps 2 and 4. Avoid promising the next run will select the row. Dispatch revalidates scheduled notices only (`src/application/use-cases/dispatch-renewal-notice-delivery.ts:145–146`). Distinguish scheduling precision from runtime, delayed starts, manual overlap and Resend's independent idempotency margin. Preserve positive run, row and provider checks.
- Review DEBT-511's opportunity count and proposed 27-hour buffer. Recheck the renewal monitor's 90-minute check-in margin and six-minute runtime (`src/adapters/jobs/send-due-renewal-notices.ts:64–73`), the independent 25-hour watcher (`scripts/watchers/operational-alert-watcher.ts:36–37`) and the 24-hour reconcile watch including unfinished runs (`src/adapters/jobs/stripe-reconcile-watch.ts:16–20,125–139`). Explain retained tolerances. Correct the observability guide's old first-deployment window. Keep the one-hour response target at line 415 separate from retention and align the next scheduled check there. Correct the one-hour log claims in the requeue guide steps 1 and 4 and `proxy.ts:357`. Its log retention at lines 58–62 and DEBT-501's Waiting row already allow up to 30 days.
- Update the firewall rationale in `docs/architecture/security.md:44`. Keep the seven-day SPEC-017 drill and fallback on the [checklist](../business/README.md#dated-and-recurring-checks).
- Test whether the exact Stripe webhook POST, already public, can avoid Clerk work in `proxy.ts` after the Authorization check. Preserve route rate limiting, signature checks, owner filtering, event handling and observability. Do not infer ownership from an unverified payload or change vendor settings. Check the two suites' deliveries during controlled runs.

**Adopted 2026-10-17 (DEBT-524 step 8):** at that Pro recheck, remove a workaround only after equivalent failure-detection evidence or the owner's explicit acceptance of the remaining risk. Longer log retention alone does not detect a stopped schedule, a missing deployment, an expired read token or a Sentry failure. Preserve AUDIT-015's independent alert/schedule detection and each record's positive verification; a quiet log window is not proof of delivery.

## Verification

- [x] Owner: the team's plan reads Pro. Read `pro`, active, on 2026-12-22.
- [x] The owner’s delegate recorded all five decisions on 2026-12-23.
- [x] Both budgets read back as active on 2026-12-23. The $20 team budget warns and the $200 project budget pauses.
- [x] After promotion #1900, on 2026-12-23: a visit to a counted page on production sent one view, without the page's query string, and the script set no cookie. Sign-in loaded no script, and in a local build of the same app code only the four counted pages include the component, so the question bank sends none. The Privacy Policy is live with its new date, and its dated record holds the receipt.
- [x] Correct the workarounds above and account for retained windows, positive checks and detection. Document equivalent evidence or explicit owner acceptance for any retired control.
- [x] Verify the E2E and provider attribution and any safe reduction in work. Preserve the unavailable interval as unknown.

Verified on 2026-12-28. Requeue and detection tests passed. All alerts and independent watches remain. The proxy test went from one Clerk call to zero on the Stripe POST and kept the Authorization refusal, other routes and methods, response policy and unmodified body. No CPU saving is assumed.

Stripe recorded 46, 18 and 17 subscribed TEST events in separate windows for the provider suite, required E2E and hosted cancellation. Customer and event markers identified 46, 15 and 17 respectively. Three were unmarked. The dev preview received 46, 18 and 17 successful Stripe requests and logged 25, 15 and 11 owner skips. Nine provider test-clock and five hosted E2E event IDs matched dev logs directly. Stripe showed no failed or pending deliveries. These runs confirm both sources. They cannot assign CPU to individual tests.

## Related

- AUDIT-015: the audit that found it.
- DEBT-534 moved to the [pre-sale checklist](../business/README.md#before-the-first-live-sale).
- DEBT-548 added the uptime check and the watcher's reading of it.

Corrected 2026-11-15: BUG-319 closed on 2026-10-23, so its Skew Protection decision is now a Waiting row. DEBT-464's Web Analytics row joins the Pro re-check. The re-check list names the monitor and watcher constants, ADR-027's cron note and the security program's audit-log exception. Since 2026-11-02 one custom firewall rule is in use, the handshake rate limit, which takes Hobby's one rate-limit slot. Web Analytics is available on Hobby; it is off by ruling, not by plan. The plan was re-read as `hobby` on 2026-11-15. The empty Resolved and receipt header lines are removed.

Corrected 2026-12-06: DEBT-543's Waiting row joins the Pro re-check, the rows the move fires now join this record as Active work, and the supply-chain policy's cron note moved to `:176-177`.

Corrected 2026-12-22: the move happened before the first live sale, after Vercel paused the team, so the record is retitled, drops to P3 and is now active work. The DEBT-464 and DEBT-543 Waiting rows and BUG-319's plan trigger moved here.

Updated 2026-12-23. The checklist keeps the seven-day traffic drill and all five decisions. With Observability Plus, runtime logs last up to 30 days. The same release as the analytics change corrected `docs/policies/supply-chain.md` and `src/adapters/jobs/scheduled-checks.ts` (DEBT-543). A delayed scheduled run can trip the alert and a dispatch does not count.

Corrected 2026-12-28: limited CPU attribution to retained observations, distinguished invocation and delivery counts, rechecked Pro limits and recorded which references were already current. The independent challenge added missed log references and corrected the production home path.
