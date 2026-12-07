# DEBT-544: CodeRabbit Learnings Wait Unread

**Status:** Verifying — closes as Resolved: CodeRabbit's app, read 2026-12-07, holds no learning recorded under the opt-out
**Priority:** P2
**Date:** 2026-12-06

---

## Summary

CodeRabbit turns pull-request chat into learnings: rules it applies to every later review. Agents comment through the owner's GitHub account, so an agent's argument for its own change can become a reviewer rule the owner never made (DEBT-515). ADR-024's decision 6 answers this by holding each new learning 30 days for the owner to reject, with a weekly issue listing them, and its 2026-10-16 amendment made that the lasting answer.

The hold was cleared only when a session raised it. After the last clearing, on 2026-11-05, nobody raised it for a month: on 2026-12-06 CodeRabbit's app held 98 pending learnings for this repository, the oldest a week from applying by itself. The weekly issue listed most of them, but no clearing followed from it, and the repository's monitors see only the 57 that left a reply.

## Evidence

- **The app, read 2026-12-06** at app.coderabbit.ai/learnings in the owner's browser, with the owner's permission:
  - no active learnings for this repository;
  - 98 pending, recorded 2026-11-13 to 2026-12-06, about four a day. Every one shows the owner's account as the requester. The oldest would have applied on 2026-12-13;
  - the app's 150 active learnings all belong to the owner's other repository, which has no hold.
- **GitHub shows 57 of the 98.** The weekly job's own scanner finds 57 CodeRabbit replies saying "Learnings added" from 2026-11-13 to 2026-12-06, one learning each, across issue comments, review comments and review bodies. The other 41 left no reply that the merge guard or the weekly issue can see.
- **Who cleared the hold, and when.** The owner bulk-deleted all 398 active learnings and disapproved the pending ones on 2026-10-15 and 2026-10-16 (DEBT-515). A session, with the owner's permission, disapproved 23 on 2026-10-21. The owner disapproved 4 on 2026-11-05, on a session's recommendation. Each time a session raised it; none followed from the weekly issue. #1476, assigned to the owner, has been open since 2026-10-12, apart from 2026-11-09 to 2026-11-16, and was last rewritten on 2026-12-01.
- **What the 98 said,** read from the app. Each was scoped to files in this repository, mostly records and guides, and paraphrased a decision or a behavior that those files or the code describe.
  - **They repeat recorded decisions.** Ten concern DEBT-511, four of them restating one accepted 40-notice limit. Six, written in two days, concern DEBT-543's late-schedule decision. As learnings, such statements tell CodeRabbit never to raise those risks again.
  - **Many tell CodeRabbit to stop raising something** ("do not require", "do not flag"), in an agent's defense of its own change.
  - **Many are snapshots that go stale:**
    - one pins a commit, and one names a Vercel CLI version;
    - several describe a planned design and say so ("not evidence that option 9 has shipped");
    - several cite BUG-343 and BUG-380, both since closed.
- **The hold does not cover every learning.** CodeRabbit's learnings page says the approval delay applies to learnings drawn from chat. A learning that the review pipeline infers by itself applies at once to its own pull request, and to others once that pull request merges. None has been seen in this repository; the gap is in what CodeRabbit documents.
- **What CodeRabbit documents about the opt-out.** The configuration schema says it "stops new Learnings and stops existing ones from being used". The knowledge-base page, under "Opt out of data retention":
  - turns off "all context sources that learn from your repository — including learnings, issues, and PR context". The list is not exhaustive;
  - says "Stateless sources like code guidelines and web search continue to work". Path instructions are review settings, not a knowledge-base source;
  - set from `.coderabbit.yaml`, permanently deletes the repository's stored knowledge-base data, including pull-request history, "the next time a pull request merges into its default branch". Here that is `main`, which only promotion pull requests reach, and CodeRabbit skips reviewing them. Whether such a merge starts the deletion is not documented. The deletion covers this repository's data only.
- **Rejected 2026-12-06.** At the owner's request, an agent working in the owner's browser read all 98 and disapproved them, so none applied. The rule it applied needed no judgment of any learning's merit: what is accurate in one already lives in the repository's files, and what is not should not bind a review.

## Impact

CodeRabbit is the only independent review this repository has. From 2026-12-13, unread agent arguments would have become its standing rules, at about four a day, and any finding it then failed to raise could have been learned away.

The hold relies on a weekly chore of about 30 learnings that happens only when a session remembers it, and the session that does it is the reviewed party. Blanket rejection keeps that from becoming judgment, but nothing keeps the chore happening. The repository's monitors cannot replace it, because they see about three learnings in five.

## Options

1. **Keep the hold, and reject pending learnings weekly.** Rejected. Clearing happens only when a session raises it, and a month without one left 98 a week from applying. The monitors that should prompt it see 57 of 98. And the hold does not cover learnings the review pipeline infers.
2. **Opt out** (`knowledge_base.opt_out: true`). DEBT-515 rejected this. It said the opt-out deletes every stored learning, accurate ones included, and turns off the other knowledge-base features that need stored data. It also said CodeRabbit did not document the opt-out's reach, while the same organization holds the owner's other repositories' learnings. Two of those reasons no longer hold: this repository has no active learnings, since DEBT-515 moved the accurate ones into repository files, and CodeRabbit now documents that the deletion covers only this repository. The third is the accepted cost:
   - reviews lose past pull-request context. "Possibly related PRs" appeared in 28 of the 56 walkthroughs from 2026-11-13 to 2026-12-06, and "Possibly related issues" in 23. They are pointers, not findings;
   - reviews lose issue context, so CodeRabbit may stop checking a change against a linked issue. This repository tracks work in records, not issues;
   - a dismissed false positive is no longer remembered, so it may come back. The remedy is a path instruction, as Review and Merge already says for a learning that contradicts the rules;
   - CodeRabbit erases its stored pull-request history for this repository, which cannot be undone. The pull requests stay on GitHub.

   Chosen: it is the only option that also stops learnings the pipeline infers.
3. **Delete learnings on a schedule through CodeRabbit's knowledge-base API**, which GitHub Cloud organizations can use. It would keep past pull-request and issue context. Rejected: it puts a CodeRabbit key that can delete the organization's learnings, the other repository's included, into CI, adds a job to maintain, and leaves an inferred learning applying until the next run.
4. **Give agents their own GitHub account.** The owner declined this on 2026-10-16 (ADR-024's amendment). It would also change only whose name a learning carries, not whether CodeRabbit records one.

## Resolution (decided)

Option 2, decided 2026-12-06 at the owner's delegation, after the owner asked for research and a decision from first principles.

- **The opt-out.** `.coderabbit.yaml` sets `knowledge_base.opt_out: true`, and a test keeps it set.
- **The hold stays only as a fallback.** `learnings.approval_delay: 30` is kept, so learnings would wait for the owner again if the opt-out were ever removed.
- **Reviewer rules stay in the repository:** `AGENTS.md`, `.claude/rules/` and `.coderabbit.yaml`'s path instructions, all changed through reviewed pull requests. The rule that agents never ask CodeRabbit for a learning stays as well.
- **The monitors stay, as partial checks.** The merge guard and the weekly learnings issue keep watching for "Learnings added" replies. A learning recorded on a pull-request head that carries the opt-out means it is not holding; one recorded on an older head is expected, even if the pull request later syncs, and the weekly issue says both. It asks the owner to reject every listed learning, and the merge guard's refusal tells the agent to tell the owner. No reply does not prove the opt-out holds, so the verification reads CodeRabbit's app. The first weekly run after the change will list the 11 learnings recorded from 2026-11-30 to 2026-12-06, all from older heads and all already disapproved.
- **The decision is recorded.** ADR-024 gains an amendment in which the opt-out replaces the hold as decision 6's control, and Review and Merge says the same.
- **Accepted remaining risk.** Reviewer rules still change through pull requests that agents write and CodeRabbit reviews, reading its configuration from the pull request's head, so a change that adds "do not flag X" is reviewed under that new instruction. Unlike a learning, that change is a diff in the repository's history: the owner and any later session can see it, find when it came in, and revert it.

## Verification

- [x] The opt-out and its test merge red first, with the full gate and CI passing. #1807 merged into `dev` on 2026-12-06 at 17:32Z; its test first failed with `expected undefined to be true`. Promote #1813 took it to `main` the same day.
- [x] CodeRabbit's app, read in the owner's browser, shows no active or pending learning for this repository recorded on a pull-request head that carries the opt-out, and no CodeRabbit reply records one on such a head. The opt-out reaches a pull request once its head carries it, from the merge into `dev`. A learning recorded on an older head does not count; it is disapproved and noted here. A learning whose source the app does not show counts against the opt-out. Read 2026-12-07:
  - **The app** showed no active learning and two pending ones. Both came from #1806, recorded at 14:10Z and 15:07Z on 2026-12-06, on heads that predate the opt-out. Both were disapproved.
  - **On GitHub,** CodeRabbit's 42 reviews of five pull requests on heads carrying the opt-out drew 67 agent replies and no "Learnings added". The 37 pull requests merged from 2026-11-20 until the opt-out drew 21 from 148 replies. At that rate the 67 would have shown about nine.

  Corrected 2026-12-07: this read was planned for 2026-12-21. The owner asked for it early, and the evidence above is what the wait was meant to gather.

## Related

- DEBT-515: learnings drawn from agents speaking as the owner; the hold and the weekly issue.
- ADR-024, decision 6 and its amendments.
- Review and Merge (`docs/guides/release/review-and-merge.md`), "Reading Findings".
