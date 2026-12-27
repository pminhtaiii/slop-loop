# 03: Recover from verification failure and reviewer feedback

**What to build:** Extend the controlled repair environment from 02 with two independent revision scenarios.

**Blocked by:** 02

**Status:** pending-dependencies

Cover story 5 in ../spec.md under ../contracts/decisions.md. Verify through Chrome and persisted verification receipts.

- [ ] In one run return a plausible patch that fails an existing regression. In another return a passing patch and provider feedback requesting changes. Verify the actual reason and absence of premature delivery in both.
- [ ] Use a corrected response and fresh required approvals. Observe the same task, a new patch digest, rerun checks and fresh acceptance before a single delivery. Prove old evidence cannot authorize the revision.
- [ ] Run a bounded exhaustion variant that stops without delivery or further dispatch. Report each scenario separately in CI.
