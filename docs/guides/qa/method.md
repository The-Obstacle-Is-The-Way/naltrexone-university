# UI QA Procedures


Scripted, repeatable test procedures that exercise the system **at the UI** — the third leg of the test triad this repo is adopting (see `docs/adr/adr-019-test-quality-practices.md`):

1. **Unit tests** (TDD, colocated) prevent regressions in logic.
2. **The rule-to-test register** (`docs/product/business-rules.md`; it replaces the Gherkin acceptance tests, not adopted on 2026-10-03) names each business rule and the tests that prove it below the UI.
3. **QA procedures** (this doc and [the procedures in `docs/guides/qa/`](./README.md)) catch the failure mode the other two structurally cannot: *software that works at the API but not at the UI*.

A QA procedure is a Markdown script (`docs/guides/qa/<subject>.md`) that a human, an agent, or a Playwright-assisted run can execute against a running app, with explicit expected results and evidence capture.

---

## Why this exists (and what Playwright E2E does not cover)

The Playwright suite (`tests/e2e/`) is deterministic regression coverage for critical journeys. QA procedures cover what it structurally leaves out:

- **Judgment-bearing checks** — "does this layout look broken?", copy tone, visual hierarchy, dark-mode token drift. Assertions can't encode taste; the design docs in `docs/design-system/` + a pair of eyes (or a vision-capable agent pass over screenshots) can.
- **Surfaces without route-level UI automation.** The 2026-08-14 audit found these gaps: rendered Clerk `/sign-in` and `/sign-up` forms (E2E proves the pricing-to-sign-up handoff but signs in programmatically via `@clerk/testing`); real-browser `/privacy`–`/terms` routes (rich unit-render tests and E2E HTTP checks exist); forced route-level `error.tsx`/`not-found.tsx`/`loading.tsx` states (the components have unit-render coverage — the quick-practice error boundary included, via `app/(app)/app/practice/quick/error.test.tsx`; only the quick-practice loading file lacks a direct render test); billing-portal round-trip; paid (card) checkout + real-browser `?checkout=cancel|error|rate_limited` banners; the route-level entitlement redirect gate (`/app/*` → `/pricing?reason=…`, unit-covered); a real-browser `PastDueBanner` state (unit-covered); account deletion via the rendered Clerk `<UserButton>`; nondefault practice-starter filters at the route level (browser-component-covered); the quick-practice status switch at the route level (browser-component-covered); history tab, non-Source filters, and pagination at the route level (the Source filter and session disclosure are browser-component-covered); feedback rating + report dialog end-to-end; exam-timer expiry at the route level (browser hook/page-model and integration coverage exist); and an **app-wide mobile sweep** (one 375×667 practice E2E and one 375×667 browser-component case exist, while the Playwright project remains Desktop Chrome).
- **Deployed-target verification.** Playwright boots its own local server (`reuseExistingServer: false`); it does not point at Vercel previews or production. QA procedures do.
- **Pre-automation staging.** A flow becomes a procedure first; once its steps are stable and mechanizable, it is *promoted* to a Playwright spec and the procedure records the handoff (see Lifecycle).

The practice procedure has absorbed Flows A–D of the former stabilization checklist's manual "Core Flow Verification" scripts, and the checklist is gone. The billing procedure supplies the draft procedure that can give `docs/architecture/environments.md` → "Operator Verification Checklist" item 8 ("Auth and payment flows have been smoke-tested on the target environment after changes") a concrete, executable form once the [two billing runs](../../business/README.md#before-the-first-live-sale) support activation and the checklist links to the register (DEBT-465 Part 4).

---

## Where they live

- **Index:** `docs/guides/qa/README.md` lists the procedures, their statuses, the surfaces not yet covered, and the template.
- **Procedures:** `docs/guides/qa/<subject>.md`, named by what they cover; there are no QA IDs.
- **Evidence:** attach representative screenshots to the pull request or the run's report, not the repository. Working screenshots stay in the gitignored `audit-screenshots/`.
- **Question content stays out of public evidence.** The repository and its pull requests are public, so a screenshot showing real question content (a stem, choices, an explanation, or a stem preview in a list) never goes into a pull request, a comment or a commit. Take such screens against the placeholder questions (seeded with `DATABASE_URL="$(pnpm local:test:target database-url)" pnpm db:seed --include-placeholders` after the [local database setup](../testing/integration-tests.md)), or keep them in `audit-screenshots/` and give the pull request a written result for each step.

## Procedure format

Every procedure uses this skeleton (copy it from `docs/guides/qa/README.md` → Template):

- **Header block:** a title naming what the procedure covers (the former `QA-001` and `QA-002` IDs appear only in history), `Status`, `Surfaces` (routes), `Preconditions` (environment, auth, seed data), `Execution modes` (which of the four modes below can run it fully vs. partially), `Estimated time`, `Promotion gate` (a gated run when `yes`; see [When procedures run](#when-procedures-run)), `Promoted to` (E2E spec path once promoted, else `—`).
- **Steps table:** `| # | Action | Expected |` — one operator checkpoint per row, with explicit actions and verifiable expectations. Write expectations against stable markers: visible text, `data-testid`, URL/query params, `aria-*` — the same seams the test-quality rules mandate.
- **Visual checks:** an explicit list of judgment checks with the governing policy doc cited per line (`docs/design-system/standards.md`, `pattern-registry.md`, `contrast.md`, `typography.md`, `bookmark-surfaces.md`). The app is forced dark (DEBT-421) — flag any light-mode leakage immediately.
- **Viewports:** default to the established audit pair — **1600×1000 desktop** and **390×844 mobile** — unless the procedure states otherwise.
- **Evidence:** which steps require screenshots, and where they land.
- **On failure:** file a bug record in `docs/records/` (behavioral defect) or flag against the design docs (visual drift). Never patch-and-forget: the procedure links the finding.

## Execution modes

Declare per procedure which modes can execute it. The constraint table below is the distilled reality of `docs/guides/testing/browser-automation.md` (DEBT-323) — do not relearn it per session.

| Mode | Auth | Can do | Cannot do |
|---|---|---|---|
| **Human** | Normal sign-in | Everything, incl. pixel judgment, Stripe-hosted card entry, the one-time headed Clerk login that seeds `/tmp/clerk-profile` | — |
| **Agent — Chrome MCP** (preferred inside Claude Code) | User's browser is typically already signed in; check `tabs_context_mcp` first | Navigate, read text/structure, click links + dialog buttons, fill inputs, screenshots, console/network reads | Trusted-pointer-only widgets; card entry |
| **Agent — agent-browser** | `--profile /tmp/clerk-profile` (human seeded once); `agent-browser close` first or the flag is silently ignored; host must match `NEXT_PUBLIC_APP_URL` exactly | Links and dialog Confirm/Cancel reliably; full-page screenshots; answer radios + Submit via the `eval` label/button-click fallback | **Tutor/Exam toggle, `SegmentedControl`, `FilterChip` — no workaround exists; steps needing them are Playwright-or-human** |
| **Playwright-assisted** | `@clerk/testing` programmatic sign-in | Toggle-dependent steps, deterministic state reset, exam-mode entry | Judgment checks (pair with screenshot review) |

Rules of engagement (restating the standing mandates):

- **Never skip a procedure because of an auth redirect — authenticate first.**
- Agent modes must **re-snapshot after every navigation or DOM change** (refs expire).
- A procedure step an agent cannot perform is marked `⚠ human/PW` in the steps table, not silently skipped; the run report states which steps were executed in which mode.

## Environments

| Target | Use for | Cautions |
|---|---|---|
| Local dev (`pnpm dev`, `NEXT_PUBLIC_APP_URL`) | Default for per-PR runs | Host exactness for Clerk cookies (`localhost` ≠ `127.0.0.1`); the preview's network-capture and "Failed to fetch" rules apply too |
| Vercel preview (`*.vercel.app`, any non-`main` branch) | Gated runs; anything involving Stripe test mode + webhooks | Every preview address is behind Vercel's login. Claude in Chrome reaches it while that browser holds a Vercel session on the owner's team, as it usually does; `agent-browser` and Playwright hold none, and neither way of giving them access has been run here yet; a shell uses `vercel curl` ([environments](../../architecture/environments.md#previews-need-a-vercel-login)). Clerk dev-mode quirk: the redirect back from Stripe Checkout can land on sign-in — environment behavior, not a bug (`docs/architecture/environments.md`). Start the browser's network capture, with its log preserved, before the run, so a failed request can be read afterward. A "Failed to fetch" matches BUG-337's signature only if the app request at the start of its redirect chain answered 307 with `x-clerk-auth-reason: session-token-but-no-client-uat` and sent its `__client_uat` cookies as "0". The failed entry is the redirected request to Clerk, so read both on that app request. Before reloading, record its reason and each `__client_uat` value, or note which couldn't be read, and never record a `__session` token. A match files a new bug that cites BUG-337, which closed with its cause never found, or adds to one already open; E2E's keeper does not run in a manual browser, so a "0" here is the original signature. The same reason with a nonzero value means another trigger, and a missing or unreadable one leaves it unconfirmed: record either the same way. Any other reason is a finding, with the same evidence |
| Production (`https://addictionboards.com`) | Post-deploy smoke only | **Signed-out/read-only checks by default.** Mutating flows use live Stripe and the real user base — production mutation is owner-initiated only |

## When procedures run

1. **Per PR (touched surfaces):** run the procedure(s) covering the UI you changed; attach representative screenshots to the PR, keeping question content out as the Evidence rules above say (this carries out `AGENTS.md`'s rule that a PR shows screenshots of any changed UI).
2. **Gated runs:** the procedures under `docs/guides/qa/` whose header says `Promotion gate: yes`, against the dev preview, before the production content bootstrap and before a promotion (dev → main) that changes their flows. A promotion that leaves those flows unchanged does not run them (DEBT-465, 2026-10-03).
   - **A Stripe API version change** changes the billing flows unless the pull request that makes it shows all four of these:
     - the new version stays within the same major release: its suffix is unchanged, as from `2026-09-30.endive` to `2026-10-28.endive`;
     - Stripe's changelog marks every entry from the current pin up to the new version non-breaking, including any monthly versions it skips;
     - no entry in that range changes a request field the app sends or a response field it reads;
     - the pull request changes no billing code, route or screen.

     Such a change runs only Billing & Entitlement's Section A and steps 13–15 against the dev preview. Step 15 opens a real portal session under the new version, and none of these steps enters a card. The required E2E creates real test-mode Checkout Sessions under the new version, and `pnpm typecheck`'s SDK-to-port contracts cover the rest of what it changes ([Stripe upgrade checklist](../../architecture/integrations/stripe.md#upgrade-checklist)). Any other Stripe version change runs the whole procedure, card steps included (owner, 2026-11-19).
3. **Post-deploy smoke:** the production-safe subset, against `addictionboards.com`.

## Lifecycle and promotion

`Draft` → `Active` → `Superseded` (promoted or retired). A Draft becomes Active after two evidenced end-to-end runs without step edits. Its behavior flow is promotable when those behavior steps are mechanizable and it has then survived at least two Active runs without step edits; judgment-only visual checks remain manual. Promotion = write the Playwright spec in `tests/e2e/`, set the procedure's `Promoted to:` field, and keep the judgment-only visual checks behind as a slimmed procedure. The procedure's header records both.

## Writing rules

1. One procedure = one user-meaningful surface or flow, executable in ≤ 20 minutes.
2. Steps are *observable actions*, expectations are *verifiable states* — no "verify it works".
3. Use the app's real vocabulary (button labels, headings) so a non-developer could execute it.
4. Preconditions must be executable, not aspirational ("subscribed E2E user" → say which user and how it is reset).
5. Destructive flows (account deletion) get a disposable account requirement in Preconditions — never the shared E2E user. On a preview, steps that need a subscriber use the permanent QA account named in Practice Core Flows' Preconditions, never the shared E2E user, whose Stripe test data automated runs change. Steps that need a non-entitled, first-time or test-clock user use the one-run accounts their procedure names instead.
6. Cite the governing policy doc for every visual check; if a pattern isn't documented, that's a finding under the frontend Discoverability Rule (`.claude/rules/frontend.md`), not a QA pass.
