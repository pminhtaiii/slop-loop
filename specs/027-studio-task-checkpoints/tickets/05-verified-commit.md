# 05: Commit verified repairs with risk-based approval

**What to build:** Turn a saved candidate into one task feature commit with visible verification evidence.

**Blocked by:** 03

**Status:** pending-dependencies

Part of #643. See specs/027-studio-task-checkpoints/spec.md (stories 7–8) and contracts/decisions.md in that feature. Implementation released under the Phase 2 decisions. Verify through Studio browser and authenticated HTTP tests with temporary Git repositories and controlled services.

- [ ] Reproduce the requested bug, repair it and compare an unrelated failing test against the original input on demand. Show actual results during work and at completion. With released policy observe one ordinary commit without prompts, parented to baseline with only the agent delta and no checkpoint ancestors. Confirm ordinary branch and tag push selection excludes every task ref without pushing. Check the mirror warning.
- [ ] Exercise regression repair within budget, failed mandatory checks, changed failure causes, incomparable inputs, flaky results, zero tests, missing runner, timeout and prerequisite scope expansion. Hold unresolved cases without modifying expectations.
- [ ] Test each sensitive category including disguised authorization logic. Require exact approval, reject stale evidence and pause on rejection. Deny secrets, foreign branches and unreleased autonomy. Interrupt commit and reconcile once. No push or delivery.
