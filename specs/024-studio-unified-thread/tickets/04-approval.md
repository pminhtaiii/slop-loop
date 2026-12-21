# 04: Decide on initial and revised plans in one interaction

**What to build:** Use the pending repair from 02 to approve and continue, ask for a revision or stop.

**Blocked by:** 02

**Status:** pending-dependencies

Cover stories 6, 7 in ../spec.md. Use the Studio browser and HTTP/SSE checks with controlled owners in Testing Decisions. Apply ../contracts/decisions.md.

- [ ] Present diagnosis, observed failure, affected locations, change and checks in plain language with expandable evidence. One click sends the bound approval then one separately validated resume after confirmation. Observe both owner requests, distinct keys, versions and decision reference. Repeated clicks cannot duplicate either.
- [ ] Lose the decision reply and separately lose the resume reply. Reconcile by owner read. Stay locked on unknown status. Offer Continue only after confirmed approval and a still-paused matching task. Never repeat approval, auto-resume on reload or reuse stale actions.
- [ ] Request changes with explicit feedback and display a revised proposal. Reject stops all task work until explicit direction. No ordinary chat reply or background model call may advance a hold.
- [ ] Fail a check and change strategy. Show the prior approach, new evidence and changed scope. Require fresh approval before revised edits. Accept in-strategy adjustments within policy. Stop a fourth material replan and verify counters never reset.
