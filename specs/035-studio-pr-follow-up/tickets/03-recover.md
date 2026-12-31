# 03: Recover a bounded PR watch without repeating effects

**What to build:** Let a developer stop and resume observation across sessions, preserving decisions and recovering interrupted operations.

**Blocked by:** 01

**Status:** done

Part of #648 under #641. See specs/035-studio-pr-follow-up/spec.md stories 1, 2, 8, 14 and contracts/decisions.md. Controlled implementation authorized in contracts/decisions.md. Add independent Unified Chat browser and authenticated Studio HTTP coverage using temporary Git repositories and controlled GitHub, provider and runner responses.

- [x] Advance the clock through expiry, pause, stop and restart. Reconcile active windows once. Retain expired and stopped states until explicit resume. End on merge or closure.
- [x] Race two sessions and stale commands. Observe one owner, invalidated stale decisions and preserved history. Retargeting or account drift holds before effects.
- [x] Exercise recovery with controlled pending operation receipts. Distinguish confirmed and ambiguous outcomes without replay. Explicit follow-up on a handed-off PR reuses its budget and leaves ready state intact.
- [x] Verify task-wide approval and rejection holds survive restart. Only unheld read-only observation resumes automatically. Count zero model calls and remote writes until explicit validated resume.

Controlled acceptance on f2851592. The independent merger verified four authenticated HTTP tests, a Unified Chat journey and a challenge covering persisted evidence after account drift and expiry. Reconciliation used controlled receipts. Live GitHub behavior remains unverified.
