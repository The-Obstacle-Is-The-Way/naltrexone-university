# Dependency Update Protocol

This is the on-call playbook for incoming Dependabot PRs and ad-hoc dependency work. It exists so dependency freshness work follows the same merge discipline as feature work: one concern, verified scope, full local gate, and CodeRabbit on the latest head.

## Default Rules

- Treat every dependency PR as executable code, even when it only changes a manifest or lockfile.
- Do not merge a red Dependabot PR, regardless of CodeRabbit state.
- Do not push commits to Dependabot-owned branches. Ask Dependabot to rebase or recreate, or spin a separate repo-owned fix PR.
- Do not bundle incidental app/test fixes into a dependency PR. Ship the fix first, then rebase the dependency PR.
- Prepare a fresh local database with the [integration setup](../testing/integration-tests.md#local-setup), including migrations and seed. `db:test:up` alone starts services; it does not prepare their data. Run the full local gate before pushing any repo-owned dependency or protocol PR:

  ```sh
  pnpm typecheck && pnpm lint && pnpm test --run && pnpm test:browser && pnpm db:test:up && pnpm test:integration && pnpm build
  ```

- Run `pnpm test:e2e` as well. It is mandatory for repo-owned dependency PRs, not conditional; if your `.env.local` lacks the authenticated E2E environment, the PR is not mergeable until someone with it runs `pnpm test:e2e` on the PR head and records the receipt in the PR body — say so there rather than skipping silently. **Do not run a Dependabot-authored head locally with shared `.env.local` credentials:** a dependency bump is executable code, and `pnpm test:e2e` loads `.env.local` into its environment (DEBT-474 F1). The owner decided on 2026-09-19 to retain the no-shared-credentials boundary. Disclose the missing PR-time E2E evidence and its route-specific compensating run: `dev` updates receive promotion-PR and post-merge `main` E2E; default-branch security updates receive only post-merge `main` E2E. In both routes, the production Deployment Check withholds the new release until main's `test`, including E2E, passes. A bump needing PR-time E2E must be reviewed and re-authored as a normal owner PR, not run from the Dependabot head.

## Group PRs: Minor and Patch Updates

For grouped minor/patch Dependabot PRs:

1. Read the PR body and upstream changelog links for every package in the group.
2. Confirm the group does not include a known special-case tool. `@biomejs/biome` is intentionally split from the catch-all group because lint-rule shifts can block otherwise-good package updates.
3. Run the full local gate on the PR head when the change is repo-owned. For Dependabot-owned branches, the hosted gate omits E2E (see below) and the head must not be run locally with shared credentials; review the diff and changelogs and merge with the E2E gap disclosed. Treat the later promotion-PR E2E as evidence only for `dev`-targeted version updates; default-branch security updates have no promotion PR and receive only the post-merge `main` run, plus any separate fix PRs required to make the base truthful.
4. Merge only when GitHub Actions, Codecov and CodeRabbit are clean on the latest head, and Vercel too for a branch it deploys. Vercel does not deploy Dependabot branches (BUG-327), so they have no Vercel status to wait for.
   - CodeRabbit gives a Dependabot PR no approval on the current plan. It refuses, even when asked: "This PR was authored by a bot without an assigned CodeRabbit review seat" (#1520, 2026-10-15). The merge guard can carry an approval from an earlier head ([Review and Merge](../release/review-and-merge.md#the-merge-guard)), but a Dependabot PR opened on this plan has no approval on any head to carry, so the guard cannot pass it.
   - Ship every Dependabot PR as a [repo-owned bundle](#bundling-overlapping-dependabot-prs), even a single one: #1522 re-authored #1520.

If one package in a group causes an unrelated failure, split or defer that package. Do not let a style-tool or test-runner change hold unrelated patch updates hostage.

## Bundling Overlapping Dependabot PRs

PRs #805 and #829 set the pattern: when Dependabot PRs overlap, one repo-owned bundle regenerates `pnpm-lock.yaml` from current `dev`, and the bundle is proven to be exactly the union of the source PRs. Serially merging generated lockfiles is not an alternative.

### Decision rule

- Bundle in three cases:
  - two or more open Dependabot PRs were generated from the same parent, and merging one would invalidate the others' lockfiles;
  - a source PR needs a repo-owned companion fix (#805's Next config pin, #829's Stripe CLI assertion and Biome schema);
  - CodeRabbit will not review the source PR, which on the current plan is every Dependabot PR (step 4 above).
- The isolation rules above still apply. Runtime-contract majors and dev-tooling majors keep their own PRs. A billing-sensitive package such as `stripe` joins a bundle only with its own recorded audit, as in #829.
- Leave the source PRs open and unmerged. Close them as superseded only after the bundle has exact-head CodeRabbit approval.
- Never hand-merge or textually merge `pnpm-lock.yaml`. pnpm generates the bundle lockfile; the verifier below only reads it.

### Procedure

The example bundles #826, #827 and #828, which is how #829 was built.

1. Fetch the source heads into local read-only refs. They live outside `refs/heads`, so nothing checks out, tracks or pushes Dependabot's branches:

   ```sh
   git fetch origin +refs/pull/826/head:refs/pr/826 +refs/pull/827/head:refs/pr/827 +refs/pull/828/head:refs/pr/828
   ```

2. Confirm the sources share one parent and that its manifest and lockfile match current `dev`. If not, ask Dependabot to rebase first:

   ```sh
   git rev-parse refs/pr/826^ refs/pr/827^ refs/pr/828^   # must print one commit three times
   git diff --quiet refs/pr/826^ origin/dev -- package.json pnpm-lock.yaml
   ```

3. Branch from current `dev`, apply each source's `package.json` change and stage the result. Dependabot has already applied `increase-if-necessary`, so these are the bundle's only manifest changes:

   ```sh
   git switch -c chore/bundle-dependabot-826-828 origin/dev
   git diff refs/pr/826^ refs/pr/826 -- package.json | git apply --3way   # repeat for each source that changes package.json
   git add package.json
   ```

   `--3way` merges each patch against the base it was made from. Git still reports a conflict when two sources edit neighbouring lines, even when they change different dependencies. Resolve each conflict before applying the next patch, since a conflicted `package.json` blocks further applies. Keep every source's specifier change, not either side whole, then run `git add package.json`.

4. Regenerate with scoped `pnpm update` commands at the source versions, under a maturity cutoff that matches when Dependabot generated the sources. `minimumReleaseAge` counts back from the current time, so a later regeneration admits transitives Dependabot could not see. That is how #829 first picked up `baseline-browser-mapping@2.11.15` when every source had 2.11.14. Use the oldest source head's commit time:

   ```sh
   CUTOFF=$(( ($(date +%s) - $(git log -1 --format=%ct refs/pr/826)) / 60 + 10080 ))
   # Every package any source bumps: #826's five, #827's Biome and #828's Stripe.
   pnpm update @clerk/nextjs@7.7.6 @clerk/ui@1.30.3 next@16.3.1 @clerk/testing@2.2.24 @stripe/cli@1.50.1 \
     @biomejs/biome@2.5.8 stripe@22.5.0 --lockfile-only --config.minimum-release-age=$CUTOFF
   ```

5. `pnpm update` rewrites caret ranges (`^22.4.0` became `^22.5.0`), which breaks `increase-if-necessary`. Restore the staged manifest and resynchronize the lockfile's specifiers under the same cutoff:

   ```sh
   git checkout -- package.json
   pnpm install --lockfile-only --config.minimum-release-age=$CUTOFF
   ```

   If this install fails, stop and diagnose its actual error. A mistyped specifier can leave the lockfile with step 4's specifiers; fix `package.json`, stage it, and repeat step 5. Network, policy and lifecycle-script failures need their own correction.

6. Verify, and paste the printed table into the PR body:

   ```sh
   pnpm install --frozen-lockfile --config.optimistic-repeat-install=false
   node --import tsx scripts/dependencies/verify-lockfile-union.ts --base 'refs/pr/826^' --source refs/pr/826 --source refs/pr/827 --source refs/pr/828 --candidate pnpm-lock.yaml
   ```

   Keep `--config.optimistic-repeat-install=false` on every local lockfile check. Without it, a repeat install whose `node_modules` state looks unchanged prints "Already up to date" and exits 0 without comparing the lockfile with `package.json` or `pnpm-workspace.yaml`. On #1702, a lockfile still carrying a removed override passed that way; with the flag, it failed with `ERR_PNPM_LOCKFILE_CONFIG_MISMATCH`.

   The verifier accepts one or more sources. For a single-source PR, pass only `--source refs/pr/N` with `--base 'refs/pr/N^'`. List every source the bundle is intended to include: the verifier cannot infer an omitted source from a correct union of the supplied inputs.

   If the frozen install fails, stop and read its error. Return to step 5 for a manifest/lockfile mismatch; a lifecycle-script, network or policy failure does not by itself prove a mismatch. Run this frozen-input audit through `node --import tsx`. Both `pnpm exec` and `pnpm run` can invoke a plain install first when `node_modules` is stale (pnpm 11's default `verify-deps-before-run: install`), rewriting the lockfile before the verifier reads it. A package alias does not bypass that pre-run check.

   The two checks cover different things. The frozen install proves that the lockfile matches `package.json`. The verifier proves that the lockfile is the union of the sources, and each importer entry it compares includes the manifest `specifier`. So a pin dropped or altered while resolving step 3 fails one check or the other.

Each argument is a git revision or a lockfile path. The verifier refuses a name that is both, and a candidate argument identical to a source argument, whether a path or revision. This argument check does not canonicalize different spellings of one path. Identical content is allowed; the structured comparison decides whether any source change is missing. Revisions always come from the repository in the current directory, even inside a git hook that exports `GIT_DIR`. It parses the YAML and compares every root and workspace importer, including whether it exists at all, and each importer's dependencies. It also compares every `packages` and `snapshots` entry, and the top-level metadata such as `lockfileVersion`, `settings` and `overrides`. Key order and layout never count as changes. The script runs the same way through a symlink or without its `.ts` extension.

| Exit | Meaning |
|---:|---|
| 0 | The candidate changes exactly the union of the source changes. |
| 1 | Unexpected failure, such as `git` being unavailable. Nothing was verified. |
| 2 | Usage or input error: a missing revision or file, an unreadable path, invalid YAML, a root mapping without `lockfileVersion`, malformed section/importer mappings, or YAML that pnpm never writes (a `---` document marker or any directive such as `%YAML` or `%TAG`, anchors, aliases, explicit tags, non-string keys, or `.nan` and `.inf`). |
| 4 | Extra: the candidate changes an entry no source changes. |
| 8 | Missing: the candidate omits a source change. |
| 16 | Unmatched: the candidate changes an entry to a value no source proposes. |
| 32 | Conflict: two sources change one entry differently. |

The parser checks the shapes needed for comparison, not the complete pnpm lockfile schema. The frozen install supplies the pnpm compatibility check.

Failure codes add up when several categories fail; 28 means extra, missing and unmatched. A newer transitive usually means a wrong cutoff: regenerate rather than edit the lockfile. Dependabot can also resolve a transitive differently from a scoped update: for the bundle of #1718 and #1717, steps 3 to 5 left three Babel helpers on `@babel/types` 8.0.8 where #1718 moved them to 8.1.2, published before the cutoff, and the verifier exited 12. When the sources share a parent, start instead from one source's own lockfile and run step 4 and 5's commands for the other sources' updates; that reproduced the union exactly. The bundle then keeps that source's own resolution, duplicates included, so run the drift check below on the bundle commit, naming every package the sources update, and list what it reports in the PR. A conflict needs a deliberate choice, such as asking Dependabot to recreate the sources from one base or bundling fewer of them. Record that choice in the PR.

A correct bundle can still report missing when the sources overlap. For example, one source drops `is-number@6.0.0` because it moves to 7, while another source's new dependency still needs 6. The bundle rightly keeps 6.0.0, so the verifier reports the first source's removal as missing, and no regeneration clears it. Treat that the same way as a conflict: confirm in `pnpm why` that the kept entry is needed, then record the overlap and the decision in the PR.

Peer suffixes overlap in the same way. pnpm writes a package's resolved peers into its key, as in `stripe@22.5.0(@types/node@24.13.4)`. If one source bumps `@types/node` and another bumps `stripe`, a correct bundle has a key that neither source has. It then reports that key as extra, the sources' own keys as missing, and the importer entry as a conflict. Regenerating or recreating the sources does not clear it, because the sources already share a base. Confirm that every unexpected key combines versions the sources chose, then record the overlap in the PR. The report shortens long values, so compare the full entries in the lockfiles themselves. The verifier has no override flag.

Receipt, 2026-10-05: starting from the sources' parent, steps 3 to 5 reproduced #829's lockfile byte for byte, with `package.json` identical to #826's. The verifier printed #829's hand-built counts: packages 54 / 23 / 7 into a union of 74, snapshots 72 / 38 / 22 into 92, importer entries 10 / 5 / 5 into 12, and 72 / 86 key deltas, all matched. The same steps without the cutoff exited 28, with 385 extra, 18 missing and 14 unmatched entries.

### Updates added beyond the sources

A bundle can also take updates that no Dependabot PR proposes, such as a release that cleared the 7-day gate after Dependabot's weekly run: #1702 added Tailwind, Vitest and Biome updates. The other checks miss their scope:

- The verifier compares the candidate with the Dependabot sources only, so it proves the bundle commit alone. Pass that commit, before any added update, as `--candidate`.
- The frozen install checks the lockfile against `package.json` and `pnpm-workspace.yaml`, and each entry's release age and trust, not which entries changed.
- CodeRabbit skips `pnpm-lock.yaml` (`path_filters` in `.coderabbit.yaml`), so it cannot see an update that changes only the lockfile. On #1702 it read the two Tailwind version lines in `package.json`; the Vitest and Biome updates, and the lockfile's 443 changed lines, went unread.

The drift check covers their scope. Finish steps 1 to 4 for each update before you add the next one:

1. Add the update in its own commit after the bundle commit. After a scoped `pnpm update`, restore `package.json`'s ranges, unless the update raises an exact pin, and resynchronize with `pnpm install --lockfile-only --config.optimistic-repeat-install=false`. Leave out step 5's cutoff: it predates the added release, so the release-age check would reject it. For a package no importer lists, `pnpm update ws@8.23.0 --lockfile-only` changed nothing on this repository's pnpm 11.3.0, and `pnpm update ws --depth Infinity --lockfile-only` moved `ws` to the newest release past the gate.
2. Run the drift check on the update's commit, naming each package the update moves on purpose:

   ```sh
   node --import tsx scripts/dependencies/verify-lockfile-drift.ts --parent HEAD^ --candidate HEAD --update ws
   ```

   `--update name@<major>` names one major line, as `brace-expansion@5` does for a version-selected override. It exits 4 on drift, applying two rules to every entry, the updated packages' own dependencies included:
   - Apart from the new versions of the named packages, no new copy may sit beside another copy on the same caret line (the same major, or for 0.x the same minor).
   - No entry that exists in both lockfiles may move a dependency onto a copy the parent lacked, onto one the parent had while the old copy stays in use, or onto an older version, unless the dependency is a named package.

   An entry keeps its key unless its peers change; only snapshot keys carry peers, so an importer's path is never shortened. A renamed entry is compared with the parent's entries of the same name and version that the candidate no longer has, so a rename whose only change is a peer these rules allow passes, as when an `@types/node` update renames `stripe@22.5.0(@types/node@24.13.4)`. So do a new copy that replaces its old one outright when only new entries use it, such as a named update's own new dependency, and an existing entry's move onto a newer copy the parent already had that leaves the old one unused. An existing entry's move onto a copy the parent lacked is drift (exit 4) unless `--update` names that copy's package or an `--allow` names the entry. It reads `packages` keys and the importers' and entries' dependency maps only: a change inside a `packages` entry, to `overrides` or `settings`, or to a tarball or git value does not show. An `--update` that changes nothing fails with exit 8. On #1702, the Vitest 5.1.0 update moved eight Babel 8 consumers from `@babel/types` 8.0.8 to a new 8.1.0 copy, and `estree-walker` from `@types/estree` 1.0.9 to a new 1.0.10 copy. Both copies were old enough and trusted, so CI passed; the check reports both, and passes the corrected lockfile.

   A copy is required only when a consumer's declared range, from `pnpm view <consumer>@<version> dependencies optionalDependencies peerDependencies`, rules out every older copy. Pass `--allow <consumer>><name>@<version>` for each consumer whose range requires it, quoted so the shell does not read `>` as a redirection, such as `--allow '@babel/helpers@8.0.8>@babel/types@8.1.0'`, and quote the range in the PR. An allowance covers only that consumer, and one that matches nothing fails with exit 8. `pnpm why <package> --config.lockfile-only=true` lists the entries that use each copy; without that setting it reads the installed packages, not the lockfile.

   After the frozen install, run `pnpm test --run tests/override-ranges.test.ts` to compare exact overrides with the ranges in installed consumers' manifests. The unit lane also runs this check on Dependabot PRs. A pin below the declared range fails. A selector such as `nanoid@3` checks only that major line. A pin such as `estree-walker>@types/estree` takes precedence over a general pin only for that parent. Review higher pins such as `qs` and range overrides such as `esbuild` by hand.
3. Remove drift by regenerating, never by editing the lockfile.
   - Add a temporary entry under `overrides:` in `pnpm-workspace.yaml` that pins the old version. When the package has several major lines, use a version selector, as in `'@babel/types@8': 8.0.8`. When an updated package needs the new copy, scope the entry to the drifted consumer, as in `'estree-walker>@types/estree': 1.0.9`.
   - Regenerate with `pnpm install --lockfile-only --config.optimistic-repeat-install=false`.
   - Remove the entry, so that `pnpm-workspace.yaml` is back to its committed state, and regenerate the same way. Without the flag, pnpm can keep the removed override in the lockfile's `overrides` block.
   - When the update's commit is the latest one and not yet pushed, first repeat step 2 on the regenerated lockfile: it is not committed yet, so pass `--candidate pnpm-lock.yaml`, with `--parent` still the update commit's parent. Then, after the checks `AGENTS.md` rule 3 asks for before a named-path commit, fold it into the update's commit with `git commit --amend --no-edit -- pnpm-lock.yaml`.
   - Otherwise, after the same checks, add a correction commit, `git commit -m "…" -- pnpm-lock.yaml`, because a force push can spend a CodeRabbit review ([Review and Merge](../release/review-and-merge.md#the-review-allowance)), and say in the PR that the update and its correction drop together. Do not repeat step 2 here. The working tree also holds any later update, whose own moves step 2 would report against this update's parent. And the drift check reports the correction's moves back onto older copies as downgrades. Instead, compare the correction commit with its parent: it may only move consumers back onto the copies they used before and remove the new copies.
4. Prove the result is stable. Nothing may be left uncommitted, both installs must pass, and the regeneration must change nothing:

   ```sh
   git --no-pager diff --exit-code HEAD -- package.json pnpm-workspace.yaml pnpm-lock.yaml &&
     pnpm install --frozen-lockfile --config.optimistic-repeat-install=false &&
     pnpm install --lockfile-only --config.optimistic-repeat-install=false &&
     git --no-pager diff --exit-code HEAD -- pnpm-lock.yaml
   ```

5. Ask an independent reviewer to read the lockfile diff, and say in the PR that CodeRabbit skipped it. On #1702, that review found the Babel drift.

## Runtime-Contract Majors

Reject isolated major updates that change the runtime contract:

- `@types/node`
- `node`
- package-manager/runtime pins such as `engines`, `.nvmrc`, CI `node-version`, or `packageManager`

These changes must ship in a coordinated runtime-alignment PR. The precedent is DEBT-392 Tier 5: Node runtime surfaces were moved together so CI, local development, Vercel, and type definitions agreed.

For example, `@types/node` 25 is not acceptable while the repo targets Node 24. Node type packages describe the runtime API surface; they are not a harmless dev-only freshness bump.

**Node.js patch releases.** The major is pinned: `engines` `24.x`, `.nvmrc` `24` and CI `node-version: 24`. The patch is not.
- **Production:** Vercel manages the patch release of its Node.js 24 runtime ([Vercel's Node.js security bulletin](https://vercel.com/kb/bulletin/node-js-security-advisory)).
- **CI:** every `actions/setup-node` step sets `check-latest: true`, so a job installs the newest Node.js 24 release.
  - Without it, setup-node uses whatever Node.js 24 the runner image has cached. On 2026-11-12 that was 24.22.2, two days after the 24.22.3 security release.
  - `tests/workflow-node-scripts.test.ts` fails on a step without the setting.
- **Local development:** run `nvm install 24` after each Node.js security release. `nvm alias default 24` then resolves to it. Carry over the global tools, such as the Vercel CLI, at their installed versions.

## Dev-Tooling Majors

Major updates in dev tooling get their own PR:

- Biome
- Playwright
- Vitest
- jsdom
- test environment packages

Expect lint and test brittleness, and treat it as migration work rather than noise. PR #328 (`jsdom` 26 -> 29) is the local precedent: upstream jsdom changed selector/CSS parsing behavior, and the repo had to replace query-string CSS selector assertions with direct `href` attribute assertions in `app/(app)/app/dashboard/page.test.tsx`.

The rule is not "avoid dev-tooling majors." The rule is "isolate them so their fallout is reviewable."

## Packages That Move Together

- **TypeScript 7 and 6.** Advance `typescript` and `@typescript/typescript6` together. Keep the Stryker `packageExtensions` TypeScript range in `pnpm-workspace.yaml` on TypeScript 6; Dependabot does not update it. TypeScript 7.1.2 exports a compiler API outside `unstable/`, so one package can go once `typescript` is on 7.1.2 or later, Stryker core is on 10.2.0 or later and every compiler-API consumer is ported (DEBT-460).
- **Clerk.** Move `proxy.ts` off `createRouteMatcher` before any `@clerk/nextjs` major.

## Schema-Validation Majors

Major updates to Zod or another validation/schema library must include a boundary-fixture audit before merge. PR #330 is the local precedent: Zod 4 changed UUID/GUID validation semantics, so app-owned ID fixtures had to be checked against `zUuid = z.guid()` and Drizzle `uuid()` columns.

Audit controller schemas, repository row fixtures, mocked controller DTOs, shared factories/fakes, and integration fixtures for shape drift. Keep provider IDs and intentional-invalid negative tests provider-shaped/invalid; fix only fixtures that cross the real validation or database boundary.

## Red CI on Dependabot PRs

Red CI is a stop sign.

1. Read the failing job log.
2. Decide whether the failure is caused by the dependency, the current base branch, or CI environment policy.
3. If the base branch is wrong, ship a separate fix PR first.
4. Ask Dependabot to rebase or recreate after the fix lands.
5. Re-evaluate the dependency PR only after the hosted gate is clean.

DEBT-393 produced two examples:

- PR #342 fixed a component-test isolation problem surfaced while investigating PR #336.
- PR #343 fixed the CI policy gap where Dependabot PRs could not access production secrets but the workflow still required E2E credential validation.

Those fixes were intentionally separate from the Dependabot-owned PR. Keep that pattern.

## CodeRabbit Rate Limits

If CodeRabbit posts a rate-limit warning, stop.

- Do not merge on green status checks alone.
- Wait for the refill window.
- Request a fresh `@coderabbitai full review` on the latest head; `@coderabbitai review` refuses once the last commit was reviewed ([Review and Merge](../release/review-and-merge.md#the-merge-guard)).
- Require a substantive non-rate-limited review on that exact head before merging.

An empty state flip or a stale prior review does not satisfy the repo rule.

## Dependabot PRs and Secrets

**Owner decision, 2026-09-19; implementation 2026-09-20:** retain [GitHub's secure default](https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-on-actions). Dependabot PR workflows cannot read repository Actions secrets; they use the separate Dependabot secret store, which remains empty (API count: zero on 2026-09-20). Copy no shared TEST-account credentials into it. The automatic read-only `GITHUB_TOKEN` still exists; “no secrets” here means no shared provider or E2E credentials, not an absence of GitHub's built-in token.

Current workflow boundaries (step names are the stable anchors):

- `Build` derives `NEXT_PUBLIC_SKIP_CLERK` from Clerk public-key availability, with shape-valid placeholders when credentials are absent; no secret expression or Clerk switch is job-scoped.
- `E2E smoke` receives real TEST-mode Clerk, Stripe, and E2E values only for main pushes, manual runs on main, and non-Dependabot same-repository PRs. The actor guard stays.
- `Evidence summary` reports the actual E2E step outcome and explicitly says shared TEST credentials are withheld from Dependabot; main E2E gates production promotion. Fork and earlier-failure reasons are unchanged.

Dependabot PR CI still runs typecheck, lint, unit, browser, integration and build. Vercel does not build Dependabot branches at all: `vercel.json`'s `git.deploymentEnabled` sets `dependabot/**` to false, so no Preview secret reaches unreviewed dependency code. A Dependabot change is first built by Vercel after review: on `dev` for a routine update, and on `main` for a security update that targets it (BUG-327, pinned by `tests/vercel-config.test.ts`). Vercel reads that setting from the branch's own commit, so a Dependabot branch created before it must be rebased first. Codecov and exact-head CodeRabbit approval remain separate merge requirements, not a claim that every bot PR automatically receives a substantive review. The E2E omission is deliberate, not pending. Do not call later evidence PR-time proof: `dev`-targeted updates get promotion-PR E2E and main E2E; security updates targeting `main` get only main E2E. [Vercel's production gate](../release/promote-to-production.md#production-deployment-check) blocks production-domain assignment until main's check passes. Its build-time migrations still run before the gate and must remain compatible with the serving release.

**Upgrade trigger:** paying customers or a second engineer. Establish a separate Stripe Sandbox (including its own products/prices) and Clerk development instance before considering Dependabot E2E credentials. A second user or a restricted key inside a shared account is not that isolation. Step scoping limits which commands receive secrets; it does not prevent dependency code executing in E2E from reading them. Release-age rules, install-script allowlists and SHA-pinned actions reduce different risks; none makes shared pre-review credential exposure acceptable.

## Dependabot Config Policy

The current `.github/dependabot.yml` intentionally separates concerns:

- `cooldown.default-days: 7` delays version-update PRs so newly published packages have a maturity window before entering the queue.
- `versioning-strategy: increase-if-necessary` keeps `package.json` ranges stable when the existing range already admits the update, reducing manifest churn.
- Group-level `applies-to: version-updates` makes it explicit that routine grouped PRs target freshness, not advisories.
- Separate `applies-to: security-updates` entries omit Dependabot cooldown so advisory PRs open promptly. Installation still obeys pnpm's minimum age. Wait for maturity, or follow the [urgent security-patch procedure](../../policies/supply-chain.md#urgent-cve-patches-before-the-7-day-cooldown) in a reviewed owner branch to add a dated, temporary `minimumReleaseAgeExclude` exception; never bypass red CI.
- The security-only entries set `open-pull-requests-limit: 0` (PR #611). A Dependabot entry emits version updates as well as security updates by default, so without the limit these no-`target-branch` entries also opened ungrouped version PRs straight at `main` with default `increase` semantics (the #604/#605 leak; the #465 `actions/checkout` major merged that way). Zero disables version updates only: per GitHub's dependabot-options-reference, `open-pull-requests-limit` does not carry the security-updates badge, and security updates run under a separate internal limit of ten — GitHub's own security-updates guide recommends exactly this limit-0 + `applies-to: security-updates` + no-`target-branch` shape for "security updates only" entries.
- `@types/node` semver-major updates are ignored until a deliberate runtime-alignment PR moves the repo to a new active LTS major.
- `@biomejs/biome` is split from the catch-all npm group so lint contract changes arrive as their own reviewable PR.

These settings do not prove package contents are benign. They only shape Dependabot's queue.

## CI's Postgres Image

CI's `Pull Postgres` steps pull one `postgres:16` digest from Docker Hub, then ECR Public, then Google's mirror, and `docker-compose.yml` runs the same digest locally (DEBT-516). Dependabot updates neither, so the refresh is by hand.

- **When.** Refresh on each PostgreSQL 16 minor release (the [roadmap](https://www.postgresql.org/developer/roadmap/) lists the dates) or on an advisory against the image. A rebuild that changes only the Debian base needs no refresh.
- **Resolve the digest from Docker Hub only**, never from a mirror's copy of the tag, and check its version:

  ```sh
  docker buildx imagetools inspect docker.io/library/postgres:16 --format '{{.Manifest.Digest}}'
  docker run --rm docker.io/library/postgres@<digest> postgres --version
  ```

- **Confirm each registry serves it.** `--raw` returns the exact index body for this check. Formatted inspection can fetch child manifests too and hit ECR Public's limit of one unauthenticated pull per second (429); ordinary unformatted inspection need not make those extra reads.

  ```sh
  for registry in docker.io/library public.ecr.aws/docker/library mirror.gcr.io/library; do
    docker buildx imagetools inspect --raw "$registry/postgres@<digest>" > /dev/null && echo "$registry serves it"
  done
  ```

  Google keeps only what it has cached. If its mirror lacks a new digest, CI still has the other two; say so in the pull request and check again before the next refresh.
- **Change four places in one pull request:** `POSTGRES_IMAGE_DIGEST` in `.github/workflows/ci.yml` and `.github/workflows/stripe-hosted-checkout-smoke.yml`, the `image` in `docker-compose.yml`, and `PINNED_POSTGRES_16_DIGEST` in `tests/ci-workflow.test.ts`. `tests/ci-service-images.test.ts` fails while the workflows and the compose file disagree. Update the PostgreSQL version in their comments too.

## CI's PgBouncer Image

BUG-352 puts both CI images through `scripts/ci/pull-image.sh`. PgBouncer tries Docker Hub, then Google's mirror: two attempts per registry, ten seconds apart, with TERM after 60 seconds and KILL ten seconds later. Four stalled attempts plus two delays take at most 300 seconds, within the seven-minute step (apart from process overhead).

The helper writes the serving repository to `GITHUB_ENV`. Compose uses that repository with its literal digest and `--pull never` at startup. A mirror pull need not create the Docker Hub reference locally, and Docker cannot tag a digest target. Local `pnpm db:test:up` retains the Docker Hub default and its normal cache behavior.

- **When.** Refresh on a PgBouncer security release, a behavior change affecting transaction pooling or ignored startup parameters, or an image advisory. BUG-367 made the first refresh, to `v1.26.1-p0`, and BUG-397 holds the second, to `v1.26.2-p0`. The weekly queue review keeps the watch, from BUG-367's Waiting row: check PgBouncer's releases, the [image's tags](https://hub.docker.com/r/edoburu/pgbouncer/tags) and the image project's [security advisories](https://github.com/edoburu/docker-pgbouncer/security/advisories), and verify the executable version, not only the tag name.
- **How.** Resolve the index digest from Docker Hub's versioned tag only. Inspect the release notes and run the version command without network access:

  ```sh
  docker buildx imagetools inspect docker.io/edoburu/pgbouncer:<version> --format '{{.Manifest.Digest}}'
  docker run --rm --network none --entrypoint pgbouncer docker.io/edoburu/pgbouncer@<digest> --version
  ```

  Confirm both registries serve the exact index body. `--raw` avoids requesting every platform manifest. Compare each file's SHA-256 with the chosen digest:

  ```sh
  for registry in docker.io mirror.gcr.io; do
    if docker buildx imagetools inspect --raw "$registry/edoburu/pgbouncer@<digest>" > "$registry.index.json"; then
      shasum -a 256 "$registry.index.json"
    else
      echo "$registry does not serve it"
    fi
  done
  ```

  Google's mirror is a cache, with no retention guarantee; direct pulls work but are outside its documented daemon-mirror usage. A refresh lands only when both sources serve the digest. If Docker Hub fails while the mirror lacks the pin, or a refresh waits more than 14 days for the mirror, ask the owner to decide whether to adopt an owner-controlled GHCR copy (BUG-352 option 4); that trigger does not authorize creating a package or adding a write-scoped copy step.
- **Where.** Change `PGBOUNCER_IMAGE_DIGEST` in `.github/workflows/ci.yml` and the literal digest in `docker-compose.yml` together, including version comments. `tests/ci-service-images.test.ts` enforces equality, explicit registry lists and no implicit workflow pulls. New workflow images must use this helper with at least two registry repositories; declarative containers cannot run it before their initial pull. BUG-345's required pooler suite must pass unchanged, or the refresh PR must explain and prove the changed behavior. Do not make it advisory.

## Supply-Chain Boundary

Dependabot tells us a version exists. It does not vouch for the package contents.

Malicious-publish defenses shipped under DEBT-394 and are live in `pnpm-workspace.yaml`: `minimumReleaseAge: 10080`, `blockExoticSubdeps`, `trustPolicy`, and `strictDepBuilds` / `allowBuilds`. Keep Dependabot `cooldown.default-days: 7` matched to `minimumReleaseAge: 10080` so Dependabot does not open PRs for versions pnpm policy intentionally refuses to install. Age-gate exceptions (`minimumReleaseAgeExclude`) are temporary by design — see docs/policies/supply-chain.md; the block is removed entirely when its last entry ages in (issue #539 precedent).
