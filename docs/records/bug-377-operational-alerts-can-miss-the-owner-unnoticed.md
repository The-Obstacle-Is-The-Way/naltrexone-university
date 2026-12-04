# BUG-377: Operational Alerts Can Miss the Owner, and Nothing Notices

**Status:** Verifying — closes as Resolved: the 2026-12-03 drill arrived by both routes
**Priority:** P2
**Date:** 2026-11-14

---

## Summary

Operational alerts reached the owner by one route: Sentry's email. On 2026-11-03 that email went missing. The alerts' workflow fired for the month's drill, and no email arrived. Nothing noticed, because the watcher checked only that the workflow fired.

The watcher reports through a GitHub issue, and so do the weekly due checks. GitHub never emailed the owner about either, because both jobs opened their issues unassigned. So for weeks the owner heard nothing: not the overdue dated actions, and not the warning that Sentry's error quota was running out, which would drop alerts too.

## Evidence

- **The drill fired and its email never arrived.**
  - On 2026-11-03 at 09:54:11Z, the renewal job's drill opened ADDICTION-BOARDS-SERVER-4 in production. SERVER-1, the first drill's issue, was still unresolved, so the new cycle opened its own issue, as designed.
  - The workflow's fire history records it at 09:54:47Z.
  - No email for it is in the owner's inbox, Trash or Spam. The owner checked Spam on 2026-11-14.
  - Emails did arrive for SERVER-1 (the first drill, 2026-10-09), SERVER-2 (2026-10-13) and SERVER-3 (an alert, 2026-11-02, from the same workflow).
- **The cause is unknown.**
  - Sentry's API keeps no record of email delivery.
  - Its status page lists no incident at that hour. The dashboard was down on 2026-11-02 from 15:20Z to 19:41Z, and the API on 2026-11-03 from 14:57Z to 16:30Z.
  - The workflow emails issue owners, falling back to recently active members (`issue_owners`, `ActiveMembers`). One Sentry forum report fixed silently missing alert emails by targeting a team instead. That is not proven here.
- **The watcher cannot see a lost email.** It reads the workflow's `lastTriggered`, which the drill moved. To the watcher, 2026-11-03 looked healthy.
- **Unassigned issues notify nobody.**
  - GitHub emails about an issue that GitHub Actions opens only to the repository's watchers and to its assignees. The repository has no watchers: `GET /repos/{owner}/{repo}/subscription` answers 404 for the owner.
  - `operational-alert-watcher.ts` and `documentation-due-checks.ts` called `createGithubAlertIssues()` with no assignee. `security-txt-renewal.mts` opened its reminders unassigned too, though none had opened yet.
  - The owner's mail has no email about #1610 (the watcher's issue, opened 2026-10-27 and reopened 2026-11-13) or #1569 (the due checks).
  - The release and fix watches and the learnings review assign the owner, as DEBT-515 established a week after the watcher shipped, and their emails arrive. The advisory watch assigns only critical and high advisories, deliberately; that is unchanged here.
- **What went unseen.** #1569 has listed 15 overdue records and the weekly queue review, some for three weeks. #1610 has reported Sentry's error quota past 80% since 2026-11-13.

## Impact

No subscriber is affected before the first live sale. After it, the same gaps could hide alerts that need the owner. A lost alert email could leave a missed renewal-notice deadline, a blocked checkout or a disabled sign-in limiter unnoticed. An unassigned watcher issue hides the checks that exist to catch exactly that.

## Options

1. **Assign the owner on every job's issue.** The watcher and the due checks then reach the owner. This does not cover a lost Sentry email.
2. **Email the owner directly from the workflow,** instead of issue owners falling back to active members. That may make delivery more reliable, but it is unproven and still one route, and the change is the owner's.
3. **Copy each fired alert into a GitHub issue assigned to the owner.** The daily watcher reads which issues the workflow fired for, from the same API it already reads with the same token scope, and opens a GitHub issue for each. That is a second route, through another provider, and the monthly drill then proves both routes. A copy can arrive a day or more after the alert, since the watcher runs daily and GitHub starts it hours late.
4. **Push alerts through Sentry's mobile app.** Push leaves from the same Sentry pipeline as the email, so it would likely fail with it.

## Resolution (decided)

Options 1 and 3.
- **Assignment.** `createGithubAlertIssues` and the security.txt reminders' adapter take the assignee as a required argument, so no job can open an issue without deciding who hears of it. Every job whose issue is for the owner passes the repository owner that Actions names in `GITHUB_REPOSITORY_OWNER`, through `repositoryOwner()`. A local run has no owner and assigns no one.
  - An open issue whose description does not change is not rewritten, so it is not reassigned either. #1610 and #1569 were assigned by hand on 2026-11-14.
- **Copies.**
  - Each Sentry issue the alerts' workflow fired for in the last seven days gets one GitHub issue, assigned to the owner. Each episode of an alert is a Sentry issue of its own, so a copy is opened once and never rewritten. Whether the owner closes it or not, it is not copied again.
  - The repository is public, so a copy's title names no alert kind. A kind such as `clerk_backend_call_limiter_failed` would tell anyone that a defense has failed. The title is the Sentry issue's ID and "Operational alert". The drill keeps its own title, so its monthly copy reads as a drill. The body links the Sentry issue, which names the alert behind a login.
  - A failed read of the fire history, a copy that could not be written, or a full page of 100 entries, which may have left older alerts out, becomes a finding in the watcher's own issue. The watcher's other findings still reach the owner.

Option 2 is held for evidence: if the alerts' workflow's email for the next drill goes missing while its copy arrives, retarget the workflow, with the owner's approval. Option 4 is not taken.

## Verification

- [x] Red first: each of the three jobs, through its default wiring, assigns its issue to the owner (2026-11-14).
- [x] Red first: a fired alert opens one copy, titled without its kind except for a drill. A later run writes nothing, whether the copy is open, closed or duplicated. A longer ID does not take another alert's copy. A failed read, a failed copy or a full page is reported beside the other findings (2026-11-14).
- [x] After promotion, the watcher's first run reads the fire history without a finding in #1610. That proves the token can read it. *Done 2026-11-14:* the first run on the promoted main reported its findings unchanged, and #1610 still held only the quota finding.
- [x] Owner: the Gmail filter uses the query in `docs/architecture/observability.md`, "Being noticed", so the copies stand out like Sentry's emails.

  *Done 2026-11-14:* with the owner's approval, the existing filter was edited in Gmail. Its query is the runbook's, and it keeps its star, label, important and never-spam actions. It now also files alerts under Primary, because the Sentry alert emails had been landing in the Updates tab among unread GitHub mail. It was read back from Gmail's filter list after saving, and old mail was left as it was. It was then the only alert filter; a lighter one for the web project's emails followed on 2026-11-15 ("Being noticed").
- [x] After promotion, the next drill, in the cycle from 2026-12-03 while the earlier drills' issues, SERVER-1 and SERVER-4, are still open (leave them unresolved until then), opens a new issue and reaches the owner by both routes: the alerts' workflow's email, whose link carries `alert_rule_id=6133179`, and its copy from `notifications@github.com`. A Sentry email from the default workflow alone does not pass; due 2026-12-04.

  *Done 2026-12-04:* the drill of 2026-12-03 opened ADDICTION-BOARDS-SERVER-8 in production at 09:54:07Z, and the alerts' workflow fired for it at 09:54:30Z. SERVER-1 and SERVER-4 were still unresolved when read on 2026-12-04. Both routes reached the owner's inbox, which this session read with the owner's approval. The workflow's email arrived at 09:56:04Z, and its link carries `alert_rule_id=6133179`. The watcher opened the copy, issue #1791, assigned to the owner, at 13:47:49Z, and GitHub's email about it arrived from `notifications@github.com` at 13:48:11Z. Gmail's filter starred both and filed them under Primary. The email arrived, so option 2 is not taken.

## Related

- DEBT-505: the alerts, the drill and the watcher this record repairs.
- DEBT-515: the assignment convention that the watcher and the due checks predate.

Corrected 2026-11-15: the Summary's single route and the unassigned calls are past tense, since the fix assigns the issues (`documentation-due-checks.ts:128`, `operational-alert-watcher.ts:454`) and copies each alert. Rechecked: SERVER-1 and SERVER-4 are still unresolved, so the next drill's condition holds.
