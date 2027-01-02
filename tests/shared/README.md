# tests/shared

Cross-suite test infrastructure utilities.

Scope:
- Environment/process helpers (`process-env`, dotenv loading)
- Fixture-loading helpers (`load-json-fixture`)
- The `drizzle.mock` transaction boundary for repository error-translation unit tests (`drizzle-mock-transaction`)
- Clerk webhook event builders that default from the recorded `tests/fixtures/clerk` payloads (`clerk-events`)
- A real Next `NextRequest`/`NextFetchEvent` pair for invoking the proxy (`next-proxy-invocation`)
- The Clerk credential shapes that E2E console redaction removes and the CI failure-output scan refuses (`clerk-credential-shapes`)
- The guard `vitest.unit.setup.ts` runs after each unit-lane file's last test: it fails the file when anything writes to the console while the file's pending dynamic imports settle (`late-console-output`)
- The guard `vitest.browser.setup.ts` runs after each browser test: it fails the test when its page sent a request that the server's input check refuses (`refused-page-requests`)
- The rejections among settled results, each with the SQLSTATE its cause chain carries, so a failed concurrency test names its cause (`describe-rejections`)
- A database session that reports the SQLSTATE of each transaction that aborts on it, including those a retry hides (`reporting-aborted-transactions`)
- Helpers that are suite-agnostic and can be used by unit, browser, integration, or E2E tests

Rules:
- Do not import from `tests/e2e/helpers/*`.
- Keep modules free of Playwright-specific dependencies.
