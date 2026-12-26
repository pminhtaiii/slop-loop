# 04: Recover interrupted tasks and wait for Resume

**What to build:** Reopen Studio on a recovered task with its correct next step or an explained hold.

**Blocked by:** 03

**Status:** pending-dependencies

Part of #643. See specs/027-studio-task-checkpoints/spec.md (stories 5–6) and contracts/decisions.md in that feature. Implementation released under the Phase 2 decisions. Verify through Studio browser and authenticated HTTP tests with temporary Git repositories and controlled services.

- [ ] Interrupt before Git write, after commit before state persistence and after acknowledgement. Reconcile exact effects once. Verify no automatic execution, duplicate save or replay after Resume.
- [ ] Change workspace bytes, remove a record or supply conflicting identities. Preserve uncertain work on hold. Original checkout drift alone permits explicit continuation against the same baseline.
- [ ] Restart during pending approval, rejection and uncertain budget settlement. Observe preserved limits and reservations, blocked dispatch and fresh approval for invalidated bindings.
