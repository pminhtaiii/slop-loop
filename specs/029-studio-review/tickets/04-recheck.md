# 04: Return corrections to the same two reviewers

**What to build:** Verify corrections and catch new defects without repeating the initial review.

**Blocked by:** 02, 03

**Status:** pending-dependencies

Part of #644 on map #641. See specs/029-studio-review/spec.md (story 4) and contracts/decisions.md in that feature. Released for source and controlled tests. Verify through Studio browser and authenticated HTTP with temporary Git, real local checkpoints and controlled model and runner responses.

- [ ] After a saved correction passes fresh checks, observe both original sessions receive their own prior context and incremental diff, including the previously passing reviewer. Failed or unavailable checks prevent dispatch.
- [ ] Resolve an earlier finding only after its reviewer confirms it. Introduce a regression in the other role and observe a new blocker. Keep full diff access and reject stale responses.
- [ ] Restart mid-correction and resume without duplicate assignments or reset counters. Hold missing continuity. Exercise three unsuccessful corrections then pause before a fourth. Show readiness only after both current passes and valid checks within limits.
- [ ] Fix F1 while leaving F2 untouched outside the delta. Verify F1 by explicit role and ID with evidence. Silence about F2 must preserve its original evidence and block readiness. Reject a new finding on an unchanged line.
- [ ] Use a controlled profile admitting the initial pair and three further pairs of reviews. Demonstrate an earlier stop under the existing tighter repair or review limit without changing that profile.
