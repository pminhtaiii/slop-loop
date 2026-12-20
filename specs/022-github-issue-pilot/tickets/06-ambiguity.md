# 06: Recover an ambiguous report without losing progress

**What to build:** Use the integrated question path to return a useful partial diagnosis while keeping missing facts visible.

**Blocked by:** 05

**Status:** pending-dependencies

See story 6 and the implementation and testing decisions in ../spec.md. Apply ../contracts/decisions.md.

- [ ] Through Studio compare the two checkout cases. Resolve one from its comment without a prompt. In the other, gather relevant evidence with existing UC-01 limits. Skip duplicate searches and stop after one round with no new facts or the first applicable budget limit.
- [ ] When an answerable subquestion remains and authorized budget allows, attempt UC-02 once for cited partial findings. Never route the result back into classification. Distinguish inference, unknowns and verified observations. Empty evidence cannot establish absence.
- [ ] Ask one material user-answerable question at a time. Resume on the same task without redoing settled searches. Reject stale, foreign or replayed answers without duplicate work. Exhaustion or unavailable tools must show findings, reason and recovery action, never dispatch a repair.
