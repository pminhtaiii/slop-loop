# 06: Reclaim delivered workspaces and preserve the task summary

**What to build:** Retire recoverable work only after validated completion or explicit discard.

**Blocked by:** 02, 04, 05

**Status:** pending-dependencies

Part of #643. See specs/027-studio-task-checkpoints/spec.md (stories 9) and contracts/decisions.md in that feature. Implementation released under the Phase 2 decisions. Verify through Studio browser and authenticated HTTP tests with temporary Git repositories and controlled services.

- [ ] Use controlled local and PR receipts and authenticated discard. For a project initialized by 02, discard preserves Git metadata. Refuse deletion without applicable release or approval. Under released policy verify only Studio task scratch, linked worktree and task refs are removed, UC-03 volumes, owner evidence, approvals and required journals survive, and developer and published refs remain unchanged. Read the summary after restart.
- [ ] Reject stale or forged receipts, wrong destinations, local-only success before requested PR, active writers, newer changes and unsafe paths. Preserve paused or failed work absent discard.
- [ ] Interrupt cleanup midway and retry without touching a replacement workspace or unrelated refs. Verify retained delivery identity supports a fresh follow-up without restoring the prior session.
