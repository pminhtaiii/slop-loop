# 01: Start a repair without disturbing the developer checkout

**What to build:** Show an isolated repair workspace from a stable Phase 1 capture.

**Blocked by:** None (can start immediately)

**Status:** in-progress

Part of #643. See specs/027-studio-task-checkpoints/spec.md (stories 1–2) and contracts/decisions.md in that feature. Implementation released under the Phase 2 decisions. Verify through Studio browser and authenticated HTTP tests with temporary Git repositories and controlled services.

- [ ] With two edits in one file, a deletion and a new test, observe the saved tree in the task and an empty initial agent delta. Verify distinct staging layers after restart and unchanged developer HEAD, index and files.
- [ ] Edit the original checkout during work. Report divergence without refreshing the task. Verify two tasks cannot access each other or host Git metadata.
- [ ] Reject forged, unstable, conflicted or replaced inputs and unsafe Git helpers. Observe no sentinel execution, excluded marker in new objects or unauthorized dispatch. Enforce setup policy and reconcile interrupted creation without duplicate worktrees.
