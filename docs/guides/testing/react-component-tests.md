# React 19 + Vitest Testing Guide

This document exists because we got burned. Every claim is validated against official sources.

Coverage reports are observational in this repo: do not add or chase numeric coverage thresholds as a quality gate; TDD discipline and behavior assertions are the enforcement mechanism. The one exception is `codecov/patch`: both merge tools require it green by name, so a change's measured patch coverage may not fall below the base target ([ADR-020](../../adr/adr-020-coverage-patch-gate.md)).

---

## Testing Decision Matrix

**Use this to pick the right tool for every test you write.**

| What you're testing | Tool | File pattern | Command | act() warnings? |
|---------------------|------|-------------|---------|-----------------|
| Render output (HTML content) | `renderToStaticMarkup` | `*.test.tsx` | `pnpm test` | No |
| Pure logic (no React) | Direct function calls | `*.test.ts` | `pnpm test` | No |
| Synchronous hook capture | `renderHook` (our helper) | `*.test.tsx` | `pnpm test` | No |
| Hooks with async state (`useEffect`, `useState` transitions) | `vitest-browser-react` | `*.browser.spec.tsx` | `pnpm test:browser` | No |
| Interactive UI (clicks, forms) | `vitest-browser-react` | `*.browser.spec.tsx` | `pnpm test:browser` | No |
| What a page sends to the server, and what it does with the answer | `vitest-browser-react` with the in-memory server (`.claude/rules/testing-browser.md`) | `*.browser.spec.tsx` | `pnpm test:browser` | No |
| Full user journeys (auth, payments) | Playwright | `*.spec.ts` | `pnpm test:e2e` | No |

### The Three Harnesses

**1. `renderToStaticMarkup`** — Render-output tests (jsdom, fast)

```typescript
// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
const html = renderToStaticMarkup(<MyComponent />);
expect(html).toContain('Expected text');
```

- First-party React API, works everywhere, no act() dependency
- Limitation: `useEffect` does not run, no interactivity

**2. `renderHook`** — Synchronous hook capture (jsdom, fast)

```typescript
import { renderHook } from '@/src/application/test-helpers/render-hook';
const output = renderHook(() => useMyHook());
expect(output.someValue).toBe(42);
```

- Built on `renderToStaticMarkup` internally
- Captures the hook's initial return value in a single render pass
- Limitation: Cannot observe async state transitions (useEffect, setState after await)

**3. `vitest-browser-react`** — Async hooks and interactive UI (real Chromium, slower)

```tsx
import { render } from 'vitest-browser-react';
import { expect, test } from 'vitest';

test('hook updates state after async operation', async () => {
  const screen = await render(<ComponentThatUsesMyHook />);
  await expect.element(screen.getByText('Loaded')).toBeVisible();
});
```

- Runs in real Chromium via Playwright — no jsdom simulation
- `render()` does not expose `act()` to test code
- `renderHook()` does expose `act()` for explicit state transitions
- Has built-in retry-ability via `expect.element` (no manual polling)
- CDP events + locator retries reduce manual sync/polling work

---

## The Problem (Historical Context)

Tests pass locally but fail in git hooks / CI with:

```text
TypeError: React.act is not a function
```

### React 19 Breaking Change

React 19 moved `act()` from `react-dom/test-utils` to the `react` package ([official upgrade guide](https://react.dev/blog/2024/04/25/react-19-upgrade-guide)).

```typescript
// React 18 (old)
import { act } from 'react-dom/test-utils';  // DEPRECATED

// React 19 (new)
import { act } from 'react';  // CORRECT
```

### @testing-library/react Compatibility Issue

`@testing-library/react` internally still references the deprecated `react-dom/test-utils.act` for backwards compatibility. When Vitest loads the **production build** of `react-dom` (which can happen when `NODE_ENV=production` leaks into the test process), that deprecated export is `undefined`.

**This is a known issue with multiple open GitHub tickets:**
- [#1392 - React.act is not a function in vitest](https://github.com/testing-library/react-testing-library/issues/1392)
- [#1413 - act() warning persists with latest versions](https://github.com/testing-library/react-testing-library/issues/1413)
- [#1061 - Testing environment not configured to support act()](https://github.com/testing-library/react-testing-library/issues/1061)
- [#1385 - render does not await act()](https://github.com/testing-library/react-testing-library/issues/1385)

### Jest vs Vitest

Jest users are largely unaffected because Jest has different module resolution behavior. This issue specifically affects **Vitest + React 19** when the test process resolves production builds (commonly due to `NODE_ENV=production` leakage from the parent shell / GUI Git client).

**Repo hardening:** We force `NODE_ENV=test` at Vitest config load time so `pnpm test --run` is deterministic even if the parent environment has `NODE_ENV=production`.

---

## Required Setup

### 1. jsdom (for `pnpm test`)

```bash
pnpm add -D jsdom
```

### 2. vitest.setup.ts

```typescript
// Tell React we're in a test environment
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
```

([React act() documentation](https://react.dev/reference/react/act))

The unit lane also loads `vitest.unit.setup.ts`. After each file's last test, it waits for the file's pending dynamic imports to settle, and fails the file if anything writes to the console meanwhile (`tests/shared/late-console-output.ts`).
- **Why.** In the unit lane's Node workers, a console call while the worker shuts down fails the whole run with `EnvironmentTeardownError`, and names no test. PR #1522's CI failed this way.
- **The usual cause.** `renderToStaticMarkup` shows a `Suspense` fallback but still starts the deferred async component behind it, such as a page section that loads the real container.
- **What it misses.** It watches only pending dynamic imports. Output from a timer or a promise that outlives them is not seen.
- **The fix.** Pass the component a slot or dependencies that start no work. Or keep Clerk off with `vi.stubEnv('NEXT_PUBLIC_SKIP_CLERK', 'true')`, paired with `vi.unstubAllEnvs()` in `afterEach`, if that path loads nothing. Otherwise, `await vi.dynamicImportSettled()` inside the test, straight after the render, while its environment is still set.

### 3. Per-file Environment Directive

Every `.test.tsx` file must start with:

```typescript
// @vitest-environment jsdom
```

**Why per-file?** Vitest 4 removed `environmentMatchGlobs` ([Vitest migration guide](https://vitest.dev/guide/migration.html)). The per-file directive is now the only way to set environment per test file.

### 4. Import Placement + Timeout Policy (DEBT-225)

For `*.test.tsx` files, dynamic imports are still required for React 19 compatibility, but import placement is policy-controlled:

- Load dynamic imports once in `beforeAll` by default
- Use `beforeEach` only when mock-order/module-reset semantics require per-test re-imports
- Do not import heavy modules inside individual `it()` blocks
- Do not add per-test magic-number timeout overrides (`it(..., 10_000)`, `{ timeout: 15_000 }`)
- Global Vitest timeout policy is defined in config:
  - `testTimeout: 10_000`
  - `hookTimeout: 15_000`

Example pattern:

```typescript
// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';

let Component: typeof import('./Component').default;

beforeAll(async () => {
  Component = (await import('./Component')).default;
});

describe('Component', () => {
  it('renders expected content', () => {
    const html = renderToStaticMarkup(<Component />);
    expect(html).toContain('Expected text');
  });
});
```

### 5. Browser Mode (for `pnpm test:browser`)

Config: `vitest.browser.config.mts` — already configured with Playwright + Chromium.

```bash
pnpm test:browser   # Runs *.browser.spec.tsx files in real Chromium
```

---

## Hook Test Migration: `renderLiveHook` to Browser Mode (Completed)

### Background

Before Browser Mode was set up (Feb 4), we built `renderLiveHook` — a custom harness using `createRoot` in jsdom to test hooks with async state transitions. It works, but produces React act() warnings because jsdom's `createRoot` goes through React's concurrent scheduler.

**Browser Mode is the correct solution for async hooks and interactive UI.** `vitest-browser-react` runs in real Chromium and uses CDP + locator retries for synchronization. `renderHook()` still provides `act()` when explicit update boundaries are needed, but this migration removes the jsdom `createRoot` warning pattern from async suites.

### Current Browser Mode Coverage

Browser Mode is no longer limited to the original DEBT-141 migration set. It is now the standing harness for async hook and interactive component suites.

Representative current hook/browser suites include:

- `app/(app)/app/history/hooks/use-history-sessions.browser.spec.tsx`
- `app/(app)/app/questions/[slug]/hooks/use-question-page-model-bookmarks.browser.spec.tsx`
- `app/(app)/app/questions/[slug]/hooks/use-question-page-model-session-navigation.browser.spec.tsx`
- `app/(app)/app/practice/hooks/use-practice-session-controls.browser.spec.tsx`
- `app/(app)/app/practice/hooks/use-practice-question-answer-flow.browser.spec.tsx`
- `app/(app)/app/practice/hooks/use-practice-question-bookmarks.browser.spec.tsx`
- `app/(app)/app/practice/hooks/use-practice-question-flow.browser.spec.tsx`
- `app/(app)/app/practice/hooks/use-practice-session-start.browser.spec.tsx`
- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-mark-for-review.browser.spec.tsx`
- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-page-model-*.browser.spec.tsx`
- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-review-stage.browser.spec.tsx`
- `app/(app)/app/practice/[sessionId]/hooks/use-practice-session-review-stage-state.browser.spec.tsx`

Retired infrastructure:
- `src/application/test-helpers/render-live-hook.tsx`
- `src/application/test-helpers/render-live-hook.test.tsx`

### Migration Pattern

**Before** (jsdom + renderLiveHook — produces act() warnings):

```typescript
// @vitest-environment jsdom
import { renderLiveHook } from '@/src/application/test-helpers/render-live-hook';

const harness = renderLiveHook(() => useMyHook(props));
try {
  await harness.waitFor(() => true);
  harness.getCurrent().doSomething();
  await harness.waitFor((output) => output.status === 'done');
  expect(harness.getCurrent().result).toBe('expected');
} finally {
  harness.unmount();
}
```


**After** (Browser Mode + vitest-browser-react — zero act() warnings):

```tsx
import { render } from 'vitest-browser-react';
import { expect, test } from 'vitest';

test('hook updates state correctly', async () => {
  // Wrap hook in a minimal component
  function HookConsumer() {
    const output = useMyHook(props);
    return <div data-testid="status">{output.status}</div>;
  }

  const screen = await render(<HookConsumer />);
  // Built-in retry-ability — no manual polling needed
  await expect.element(screen.getByTestId('status')).toHaveTextContent('done');
});
```

Since Vitest 5, `toHaveTextContent` matches the element's whole text exactly. `toMatchTextContent` keeps the older partial match and accepts a RegExp; use it for `.not` checks too, where an exact-match negative would pass on any other text.

### What stays in jsdom

The `renderHook` helper (not `renderLiveHook`) stays. It uses `renderToStaticMarkup` for synchronous hook capture and has zero act() warnings. Many colocated `.test.tsx` suites use it for initial-state-only hook coverage.

### Browser Mode Mocking Note (Controller Boundaries)

A server action cannot run in a browser. `vitest.browser.setup.ts` therefore replaces the action modules that the signed-in pages call, with top-level `vi.mock(modulePath, { spy: true })`. In the test, connect the page to the in-memory server, or make up a reply with `vi.mocked(...)`. `.claude/rules/testing-browser.md` says when to use which.

`{ spy: true }` preserves unstubbed real exports while making sealed ESM exports configurable. Factory-form `vi.mock(modulePath, () => ({ ... }))` for own-code paths is not the current pattern; existing sites are a DEBT-472 ratchet floor and cannot grow.

This is the targeted sealed-ESM exception defined by `.claude/rules/testing.md` → “Test-Double Fidelity: Shape vs. Behavior.” That section is the single source for test-double vocabulary, the shape-vs-behavior decision, and external-module exceptions.

Also keep hook inputs/callback refs stable in tests (avoid recreating object/function dependencies on every render), or React effects can re-trigger indefinitely.

---

## The Ecosystem Reality

Avoid `@testing-library/react` in this repo. Our maintained path is:

- `renderToStaticMarkup` for render-output tests
- `renderHook` for synchronous hook capture
- `vitest-browser-react` for async hooks and interactive UI
- Playwright for full user journeys

**Our stance (current repo policy):**
- Do NOT use `@testing-library/react` (Vitest + React 19 compatibility broken, no fix coming)
- Use `renderToStaticMarkup` for render-output tests (`pnpm test`)
- Use `renderHook` for synchronous hook capture (`pnpm test`)
- Use `vitest-browser-react` in Browser Mode for async hooks and interactive tests (`pnpm test:browser`)
- Use Playwright for E2E user journeys (`pnpm test:e2e`)

---

## Deprecated Packages (DO NOT USE)

| Package | Status | Source |
|---------|--------|--------|
| `react-test-renderer` | **Deprecated in React 19** | [Official deprecation notice](https://react.dev/warnings/react-test-renderer) |
| `react-dom/test-utils` | **Deprecated in React 19** | [React 19 Upgrade Guide](https://react.dev/blog/2024/04/25/react-19-upgrade-guide) |
| `@testing-library/react` | **Avoid** (zombie maintenance, broken with Vitest + React 19) | [Issue #1392](https://github.com/testing-library/react-testing-library/issues/1392) |
| `environmentMatchGlobs` | **Removed in Vitest 4** | [Vitest Migration Guide](https://vitest.dev/guide/migration.html) |

### Legacy: `renderLiveHook` (retired)

`src/application/test-helpers/render-live-hook.tsx` was built on Feb 1 before Browser Mode was set up. It used `createRoot` in jsdom and produced `act()` warnings. It has been retired after the DEBT-141 migration.

---

## Fakes Over Mocks

Use `.claude/rules/testing.md` → “Test-Double Fidelity: Shape vs. Behavior” as the canonical rule. It defines fake, stub, spy, mock, and contract test once; it also owns the decision between a narrowly typed shape-only stub and a behavioral fake with a fake↔real contract. This guide adds only the Browser Mode sealed-ESM mechanics above.

---

## Test File Locations

| Type | Location | Pattern | Command |
|------|----------|---------|---------|
| Unit (logic) | Colocated | `*.test.ts` | `pnpm test` |
| Component (render) | Colocated | `*.test.tsx` | `pnpm test` |
| Hook (async/interactive) | Colocated | `*.browser.spec.tsx` | `pnpm test:browser` |
| Integration | Separate | `tests/integration/*.integration.test.ts` | `pnpm test:integration` |
| E2E | Separate | `tests/e2e/*.spec.ts` | `pnpm test:e2e` |

---

## Checklists

### New `.test.tsx` (render-output)

- [ ] First line: `// @vitest-environment jsdom`
- [ ] Use `renderToStaticMarkup` for render-output tests
- [ ] Load dynamic imports in `beforeAll` (or `beforeEach` only when mock order requires it)
- [ ] Avoid inline imports in `it()` blocks
- [ ] Do not add per-test timeout overrides; use global Vitest timeout policy
- [ ] Assert on HTML content: `expect(html).toContain('text')`
- [ ] Use fakes for DI, not vi.mock() for our code

### New `.browser.spec.tsx` (async hooks / interactive)

- [ ] Use `import { render } from 'vitest-browser-react'`
- [ ] Use `await expect.element(locator)` for assertions (built-in retry)
- [ ] Run with `pnpm test:browser`
- [ ] Use fakes for DI where the code under test supports injection
- [ ] For what a page sends to the server, connect it to the in-memory server (`.claude/rules/testing-browser.md`). Make up a reply with `vi.mocked(...)` only for an error, or an order of replies, that this server cannot give

---

## History

| Date | Change |
|------|--------|
| 2026-02-01 | Created after intermittent act() failures in pre-push hooks |
| 2026-02-01 | Removed react-test-renderer (deprecated in React 19) |
| 2026-02-01 | Standardized on renderToStaticMarkup for render-output tests |
| 2026-02-01 | Validated all claims against official sources |
| 2026-02-01 | Built renderLiveHook workaround for async hook testing in jsdom |
| 2026-02-04 | Added Vitest Browser Mode + vitest-browser-react (`pnpm test:browser`) |
| 2026-02-07 | Clarified 3-tier testing strategy; renderLiveHook superseded by Browser Mode |
| 2026-02-07 | Added hook test migration guide (DEBT-141) |
| 2026-02-07 | Completed DEBT-141 migration and removed renderLiveHook harness |
| 2026-02-17 | Added DEBT-225 guidance: import placement in hooks + explicit Vitest timeout policy |
| 2026-03-17 | Updated Browser Mode guidance to match the expanded current browser-spec footprint and current mocking patterns |

---

## Sources

All claims in this document are validated against these sources:

- [React 19 Upgrade Guide](https://react.dev/blog/2024/04/25/react-19-upgrade-guide)
- [React act() Documentation](https://react.dev/reference/react/act)
- [react-test-renderer Deprecation Notice](https://react.dev/warnings/react-test-renderer)
- [Vitest Migration Guide](https://vitest.dev/guide/migration.html)
- [Vitest Browser Mode — Component Testing](https://vitest.dev/guide/browser/component-testing)
- [vitest-browser-react (GitHub)](https://github.com/vitest-community/vitest-browser-react)
- [testing-library/react-testing-library Issue #1392](https://github.com/testing-library/react-testing-library/issues/1392)
- [testing-library/react-testing-library Issue #1061](https://github.com/testing-library/react-testing-library/issues/1061)
- [testing-library/react-testing-library Issue #1413](https://github.com/testing-library/react-testing-library/issues/1413)
