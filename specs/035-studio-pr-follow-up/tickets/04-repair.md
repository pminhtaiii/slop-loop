# 04: Approve and publish one verified correction on the same PR

**What to build:** Turn a current proposal and durable approval into one isolated verified revision and restart observation.

**Blocked by:** 02, 03

**Status:** in-progress

Part of #648 under #641. See specs/035-studio-pr-follow-up/spec.md stories 7–10 and contracts/decisions.md. Controlled implementation authorized in contracts/decisions.md. Add independent Unified Chat browser and authenticated Studio HTTP coverage using temporary Git repositories and controlled GitHub, provider and runner responses.

- [ ] Show scope, identity, evidence, allowed effects and separate conversation permissions. Declines, duplicate approvals, monitor-only, holds, scope changes and stale evidence produce no unauthorized effects.
- [ ] Inspect bare remote, ancestry and checkout. Only the verified and twice-reviewed correction lands on the pinned existing branch. Reject changed tips, conflicts, protected targets, failed checks, workflow edits and unexplained deltas.
- [ ] Simulate concurrent approval, lost push acknowledgement and restart. Reconcile the confirmed successor once or hold. Invalidate old results and poll the new commit.
- [ ] Reserve once per attempt. Count failed repairs. After three across commits and restarts block a fourth and present history. Waiting and investigation do not spend rounds.
- [ ] Without the released policy exception require exact commit and push previews and approvals or hold. Simulate the exception under controlled policy and reject deviations from approved files, message, correction and target.
