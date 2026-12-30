# 05: Recover concurrent work and review one final revision

**What to build:** Reopen the concurrent workflow from 03 and obtain two read-only verdicts on the final combined candidate.

**Blocked by:** 03

**Status:** done

Part of #647 under #641. See specs/034-studio-parallel-repair/spec.md stories 7–8 and contracts/decisions.md. Planning only until released. Add independent Unified Chat browser and authenticated Studio HTTP coverage with temporary real Git repositories and controlled provider and runner responses.

- [x] Interrupt dispatch, provider reservation, checkpoint and integration before and after effects. Restart with exact receipts and demonstrate one outcome per operation, preserved budgets and no duplicate writes. Hold unknown outcomes, changed refs and stale leases. Stop fences late effects. Recovery alone performs no model call or redispatch. Require explicit resume with current authorization and preserve approval holds.
- [x] Verify the full reproduction and required checks on a fixed revision. Observe independent Standards and Spec verdicts over the full task change. Refuse wrong revisions, missing evidence, blockers and attempted reviewer writes.
- [x] Use a controlled corrected submission to check fresh verification, both renewed reviews and role-specific finding continuity. Reopening a finished review preserves its exact identity. No delivery on ambiguity.

Independent controlled verification passed on the merged tree at 12915772, identical to 7cf76f20. See the parallel-resume [HTTP suite](../../../tests/runtime/integration/parallel-resume.test.ts) and [Chrome journey](../../../tests/runtime/integration/parallel-resume.browser.mjs), with passing [runtime](https://github.com/pminhtaiii/slop-loop/actions/runs/52668577308/job/162994477522) and [additional browser](https://github.com/pminhtaiii/slop-loop/actions/runs/52668577275/job/163001047440) jobs. This evidence covers controlled responses only.
