---
paths:
  - "app/**"
  - "components/**"
---

# Frontend Rules (Next.js App Router)

## Tech stack

- **Next.js 16** (App Router) with React 19
- **Tailwind CSS v4** + **shadcn/ui** (primitives in `components/ui/`)
- **Clerk** for auth (`@clerk/nextjs`)
- **Biome** for lint + format (not ESLint/Prettier)

## Canonical UI Patterns (Standards Enforcement)

ALWAYS refer to these design docs as sources of truth when editing
files in `app/**`, `components/**`, or any UI surface:

- `docs/design-system/standards.md` — tokens, focus rings, spacing, typography
- `docs/design-system/pattern-registry.md` — opacity scale, foreground ramps, dark-mode rules
- `docs/design-system/contrast.md` — WCAG AA contrast targets
- `docs/design-system/layout.md` — layout composition
- `docs/design-system/typography.md` — text-size discipline
- `docs/design-system/bookmark-surfaces.md` — bookmark appearance decision tree

Mandatory patterns — never diverge:

### 1. Focus rings (single canonical pattern)

Use the `<Button>` component (which has the ring built in) OR copy the
canonical pattern EXACTLY:

    focus-visible:outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px]

Never hand-roll variants. Never change the ring opacity or width. If
your interactive element cannot use Button, copy the pattern, then ADD
the new component to `components/theme-token-regression.test.tsx` in
the same PR so the regression guard covers it.

### 2. Opacity scale (background + hover)

When using `bg-muted`, `bg-foreground`, or similar layer fills, use
ONLY the canonical opacities from `pattern-registry.md` § 1.2:

| Opacity | Use |
|---|---|
| `/20` | Tint (non-interactive backgrounds inside cards) |
| `/40` | Subtle hover inside cards |
| `/50` | Standard hover on page background |
| `/60` | Exception-only emphasized hover (requires design review) |
| `/80` | RESERVED — do not use |
| `/100` | RESERVED for solid fills only — do not use for hover |
| Documented foreground-ramp values (`/5`, `/[0.06]`, `/[0.07]`, `/[0.08]`, `/[0.12]`, `dark:hover:bg-foreground/[0.05]`) | Allowed ONLY in the exact Pattern Registry contexts (`I-1`, `I-2`, `I-3`, `I-4`, `M-4`) |
| Undocumented arbitrary values (`/[0.03]`, `/[0.10]`, `/[13%]`, etc.) | NEVER USE — add the pattern to the registry first or choose an existing token |

If your use case is not on the scale, add it to `pattern-registry.md`
with a rationale, THEN implement.

### 3. Semantic tokens (NEVER raw colors)

Use `bg-primary`, `text-foreground`, `text-muted-foreground`,
`border-border`, etc.

NEVER use raw hex (`#fff`, `#121212`) or palette colors (`bg-zinc-400`,
`text-slate-300`) in `.tsx` UI code except documented third-party API
seams such as Clerk `appearance.variables`.

Enforcement: `components/theme-token-regression.test.tsx` blocks raw
palette regressions in selected high-risk components. Add new components
to this test when they expand the design surface and need token/opacity
coverage.

### 4. Component-system mandate

All production UI interactive click targets MUST use the `<Button>`
component (standards.md § 2). Raw `<button>` is allowed in production
only inside `components/ui/` primitives and app-shell disclosure toggles
per Pattern Registry I-6. The production Biome restriction intentionally excludes
`*.test.tsx`, `*.browser.spec.tsx`, `*test-helpers.tsx`, and
`*.probes.tsx`; native semantic controls are allowed there only in
test-only hook/state-machine probes, while tests whose subject is Button
or design-system behavior must still use `<Button>`.

Only the
documented `components/mobile-nav.tsx` Pattern Registry I-6 app-shell
disclosure exception remains; its exact-one count stays enforced by the
theme regression test because a file-level lint exception cannot bound it.

### 5. Dark-mode strategy

Semantic tokens handle light/dark automatically. Component-specific
`dark:` overrides are allowed ONLY when they appear in
`pattern-registry.md` or `contrast.md`. If the same dark
override appears in 2+ components, promote it into a shared primitive
or a constant in `lib/shared-styles.ts`.

---

## Discoverability rule

If you cannot find a pattern documented in the design docs above, do
not invent one. Either:

(a) Add it to `pattern-registry.md` with rationale and design review,
    THEN implement.

(b) File a debt record in `docs/records/` proposing the addition, with a
    row in `docs/records/README.md`.

NEVER ship a one-off pattern that diverges from the documented system
without a corresponding doc entry.

## Routing

Import routes from `lib/routes.ts` — NEVER hard-code route strings.

```typescript
import { ROUTES } from '@/lib/routes';

// Correct
<Link href={ROUTES.APP_DASHBOARD}>Dashboard</Link>

// Wrong
<Link href="/app/dashboard">Dashboard</Link>
```

A test may assert a public path as a literal: production reads `ROUTES`, so a test that read it too would pass with a wrong constant.


## Component patterns

- Keep components small (target <300 lines per file)
- Extract custom hooks into `hooks/` subdirectories
- Use `components/ui/` shadcn primitives, don't reinvent
- Server Components by default; add `'use client'` only when needed
- Define components and hooks at module level. A page takes its injected dependencies through an optional `deps` prop (`BillingPage`, `BookmarksPage`, `HistoryPage`), not a factory that returns the page. Biome's `noNestedComponentDefinitions` rejects a component defined inside another component everywhere; `noComponentHookFactories` rejects component and hook factories everywhere except the files a test runner collects (`*.test.ts(x)`, `*.browser.spec.tsx`, `tests/e2e/**/*.spec.ts`). Test helpers and route handlers stay covered, because production code can import a helper and a `.ts` file can build components with `createElement`. Where the rule flags code that is not the hazard it guards, such as a route handler factory returning `POST` (not a component) or `renderHook`'s probe (rendered once per call, never inside another component), add a line `biome-ignore lint/...` with the reason. Use only line lint suppressions, which lint rejects once unused; `tests/biome-suppression-policy.test.ts` enforces that, and `tests/react-component-lint-policy.test.ts` pins the rule scope.

## Key files

| File | Purpose |
|------|---------|
| `proxy.ts` | Clerk middleware (route protection) |
| `lib/env.ts` | Zod-validated environment variables |
| `lib/routes.ts` | Route constants (ROUTES object) |
| `lib/container.ts` | Composition root; `createAuthGateway()` reads the signed-in user |
| `components/ui/` | shadcn/ui primitives |

## Error handling in UI

- Every error state MUST have an escape hatch (navigation away, not just "Try again")
- Loading states must be shown for all async operations
- A form's action, or a route, that checks its own fields refuses before any controller does. Report such a refusal with `reportRefusedRequest` (`lib/report-refused-request.ts`), as `app/pricing/subscribe-to-plan.ts` does, or nobody hears that the page is broken.

## Waiting for the server

Next sends a page's server actions one at a time, and keeps a React transition open until the last one is answered. A transition that the page starts meanwhile stays pending until then, and React holds back what was set in it.

- Don't ask `useTransition` whether a page is busy, and don't set a page's state in a transition. Run the requests the learner is waiting for with `useForegroundRequests` (`app/(app)/app/shared/hooks/`), and turn buttons off on its `isPending`.
- A background read, such as bookmarks, a rating or the exam's clock, turns off only a button that needs its answer.
- Put the read the learner waits for first. A later one waits for every one before it.
- A link ends that order: what is sent after it can overtake the request on its way. So a page that reads its question again on return first waits for the answer it is still sending, as `use-practice-question-answer-flow.ts` does.
- Give every request that a page waits for a time limit (`withTimeout`), also one that only follows up on another. Without it, the page can wait for ever.
- A press can land on what has just appeared or moved under the learner's finger. So a practice page ignores presses for a moment after its question has loaded or moved (`usePressGuard`).

## Leaving a page and coming back

Next.js hides a page the learner leaves instead of closing it, and shows the same one if they return soon ([its guide](https://nextjs.org/docs/app/guides/preserving-ui-state)). Effects stop, then run again on return. State and refs survive, and a reply can arrive while the page is hidden or after the learner is back.

- Clear a busy flag when its request ends, even while the page is hidden ([the React team explains why](https://github.com/reactwg/react-18/discussions/82)). Don't clear it because the page hides, unless the page reads that state again on return: the request is still running, and the learner could send it twice.
- Use `isMounted()` only to skip a navigation, a toast or an error report. Still say it when something the learner sent was not stored: they may not come back. Once the server has answered, retire or rotate the request's idempotency key before that check, or the next save repeats the old reply. Keep the key if no reply came, or if the learner could send the same thing again without knowing it was stored, such as a feedback report.
- Decide what survives. Keep what the learner was composing, such as an unsaved answer or a half-written report. Hold it in the page, not in a part the page takes away while it reads again on return: that part's state goes with it. Clear what is out of date, such as an old error, in an effect's cleanup.
- A form in a shared layout, such as the trial banner, must not be answered with a `redirect()` to another page of the app. Next then builds everything in that layout again, and every page the learner left loses its state. Return the outcome, and navigate in the browser. If the layout must change as well, call `router.refresh()` there after the move. A form inside one page rebuilds only that page.
- Left pages also outlast a sign-out. The signed-in layout (`app/(app)/app/layout.tsx`) is keyed by the learner, so a change of account drops every page under `/app`. `/pricing` is outside it, so its view has the same key (`app/pricing/page.tsx`). Give any other page that keeps what a signed-in person entered one too. A key works only once the page renders again, and a tab that slept has not: a form that carries someone's agreement also posts whom it was shown to, and the server refuses it from anyone else. No key covers memory outside the page, such as a module's `Map`: key that by something no other learner has, such as a session ID.
- Test every control that saves or sends something: use it, leave, return and use it again, with the reply arriving before and after the return. Add a row to `app/(app)/app/leaving-a-page.browser.spec.tsx`. The practice session page has its own cases in `use-practice-session-page-model-cached.browser.spec.tsx`.
