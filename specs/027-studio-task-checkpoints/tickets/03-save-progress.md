# 03: Save incomplete work at task boundaries

**What to build:** Show durable recovery progress for a linear repair before verification succeeds.

**Blocked by:** 01

**Status:** pending-dependencies

Part of #643. See specs/027-studio-task-checkpoints/spec.md (stories 4) and contracts/decisions.md in that feature. Implementation released under the Phase 2 decisions. Verify through Studio browser and authenticated HTTP tests with temporary Git repositories and controlled services.

- [ ] Exercise every mandatory event and the dirty timer with a controlled clock, plus a coder request. Verify runtime-only writes, ordered parents, unchanged-tree reuse, durable state before acknowledgement and zero review calls or routine prompts.
- [ ] Check failing tests can checkpoint under the released policy. Deny direct agent writes, secret and out-of-scope deltas before storage. Verify current approval policy still gates writes without release.
- [ ] Simulate concurrent saves and failed persistence. Preserve edits, record intent and prevent dependent execution or duplicate commits.
