import { isMain } from '../lib/entry-point.mts';
import { e2eServerTargetRefusal } from './local-e2e-target';

// Playwright waits for this line before it probes, builds or starts the app.
/* v8 ignore start */
if (isMain(import.meta.url)) {
  const refusal = e2eServerTargetRefusal(process.env);
  if (refusal) {
    console.error(`${refusal.message} ${refusal.fix}`);
    process.exitCode = 1;
  } else {
    console.log('E2E target is local');
  }
}
/* v8 ignore stop */
