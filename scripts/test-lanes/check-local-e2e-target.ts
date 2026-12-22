import { isMain } from '../lib/entry-point.mts';
import { e2eServerTargetRefusal } from './local-e2e-target';

// playwright.config.ts runs this before it builds or starts the app.
/* v8 ignore start */
if (isMain(import.meta.url)) {
  const refusal = e2eServerTargetRefusal(process.env);
  if (refusal) {
    console.error(`${refusal.message} ${refusal.fix}`);
    process.exitCode = 1;
  }
}
/* v8 ignore stop */
