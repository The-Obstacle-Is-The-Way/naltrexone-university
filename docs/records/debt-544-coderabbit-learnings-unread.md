# DEBT-544: CodeRabbit Learnings Wait Unread

**Status:** Open — opt this repository out of CodeRabbit's knowledge base (option 2), red first
**Priority:** P2
**Date:** 2026-12-06

---

## Summary

CodeRabbit turns pull-request chat into learnings: rules it applies to every later review. Agents comment through the owner's GitHub account, so an agent's argument for its own change can become a reviewer rule the owner never made (DEBT-515). ADR-024's decision 6 answers this by holding each new learning 30 days for the owner to reject, with a weekly issue listing them, and its 2026-10-16 amendment made that the lasting answer.

The hold went unused. On 2026-12-06, CodeRabbit's app held 98 pending learnings for this repository, recorded from 2026-11-13 on, and none had been approved or rejected. The oldest would have applied by itself on 2026-12-13.

## Evidence

- **The app, read 2026-12-06** at app.coderabbit.ai/learnings in the owner's browser, with the owner's permission:
  - no active learnings for this repository, since the owner bulk-deleted 398 on 2026-10-15 (DEBT-515);
  - 98 pending, recorded 2026-11-13 to 2026-12-06, about five a day. Every one shows the owner's account as the requester;
  - the app's 150 active learnings all belong to the owner's other repository, which has no hold.
- **The weekly issue went unread.** #1476 is assigned to the owner and was rewritten each week, most recently 2026-12-01. No learning was rejected from it.
- **What the 98 said.** Each was scoped to files in this repository, mostly records and guides, and paraphrased a decision or a behavior that those files or the code describe.
  - **They repeat recorded decisions.** Ten concern DEBT-511, four of them restating one accepted 40-notice limit. Six, written in two days, concern DEBT-543's late-schedule decision. As learnings, such statements tell CodeRabbit never to raise those risks again.
  - **Many tell CodeRabbit to stop raising something** ("do not require", "do not flag"), in an agent's defense of its own change.
  - **Many are snapshots that go stale:**
    - one pins a commit, and one names a Vercel CLI version;
    - several describe a planned design and say so ("not evidence that option 9 has shipped");
    - several cite BUG-343 and BUG-380, both since closed.
- **The hold never covered every learning.** CodeRabbit's learnings page says the approval delay applies to learnings drawn from chat. A learning that the review pipeline infers by itself applies at once to its own pull request, and to others once that pull request merges.
- **CodeRabbit now documents the opt-out's reach.** Its knowledge-base page, under "Opt out of data retention", says what the opt-out does:
  - it turns off learnings, issue context and past pull-request context;
  - "Stateless sources like code guidelines and web search continue to work";
  - set from `.coderabbit.yaml`, it permanently deletes the repository's stored knowledge-base data, including pull-request history, the next time a pull request merges into the default branch (`main`). That deletion covers this repository's data only.
- **Rejected 2026-12-06.** At the owner's request, an agent working in the owner's browser read all 98 and disapproved them, so none applied.

## Impact

CodeRabbit is the only independent review this repository has. From 2026-12-13, unread agent arguments would have become its standing rules, at about five a day, and any finding it then failed to raise could have been learned away.

Clearing them by hand is a weekly chore of about 35 learnings, which three weeks show does not happen. If a session cleared them instead, the reviewed party would be judging its own rules.

## Options

1. **Keep the hold, and reject pending learnings weekly.** Rejected for two reasons. Three weeks show nobody does it. And the hold never covered learnings the review pipeline infers itself.
2. **Opt out** (`knowledge_base.opt_out: true`). DEBT-515 rejected this for three reasons, and none still holds:
   - "It deletes accurate learnings": this repository has none stored, and DEBT-515 moved its 23 keepers into repository files;
   - "it turns off the other knowledge-base features": CodeRabbit now names them, and code guidelines and web search, which this repository's reviews rely on, keep working;
   - "its reach is undocumented": it is documented now, and the deletion is limited to this repository.

   The cost: reviews lose past pull-request context and issue context. Also, CodeRabbit erases its stored pull-request history for this repository at the next merge into `main`, which cannot be undone; the pull requests themselves stay on GitHub. Chosen.
3. **Delete learnings on a schedule through CodeRabbit's learnings API.** Rejected: it has the same effect as option 2, but adds a CodeRabbit credential in CI and a job to maintain.
4. **Give agents their own GitHub account.** The owner declined this on 2026-10-16 (ADR-024's amendment). It would also change only whose name a learning carries, not whether CodeRabbit records one.

## Resolution (decided)

Option 2, decided 2026-12-06 at the owner's delegation, after the owner asked for research and a decision from first principles.

- **The opt-out.** `.coderabbit.yaml` sets `knowledge_base.opt_out: true`, and a test keeps it set.
- **The hold stays.** `learnings.approval_delay: 30` is kept, so learnings would wait for the owner again if the opt-out were ever removed.
- **Reviewer rules stay in the repository:** `AGENTS.md`, `.claude/rules/` and `.coderabbit.yaml`'s path instructions, all changed through reviewed pull requests. The rule that agents never ask CodeRabbit for a learning stays as well.
- **The monitors stay.** The merge guard and the weekly learnings issue keep watching for "Learnings added" replies. Under the opt-out, any such reply means the opt-out is not holding, and the weekly issue says so.
- **The decision is recorded.** ADR-024 gains an amendment that replaces decision 6's hold with the opt-out, and Review and Merge says the same.

## Verification

- [ ] The opt-out and its test merge red first, with the full gate and CI passing.
- [ ] After promotion, no CodeRabbit reply on this repository records a learning: the weekly learnings issue lists none through 2026-12-21, and CodeRabbit's app shows no new learning for this repository.

## Related

- DEBT-515: learnings drawn from agents speaking as the owner; the hold and the weekly issue.
- ADR-024, decision 6 and its amendments.
- Review and Merge (`docs/guides/release/review-and-merge.md`), "Reading Findings".
