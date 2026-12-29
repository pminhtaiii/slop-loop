# 02: Confine a coding assignment to its registered worktree

**What to build:** Run the approved assignment from 01 in a host-owned isolated worktree and hand back a scoped private commit.

**Blocked by:** 01

**Status:** pending-dependencies

Part of #647 under #641. See specs/034-studio-parallel-repair/spec.md stories 2–3 and contracts/decisions.md. Planning only until released. Add independent Unified Chat browser and authenticated Studio HTTP coverage with temporary real Git repositories and controlled provider and runner responses.

- [ ] Capture a dirty source with staged and unstaged edits in one file plus eligible untracked work. Check creation identity, clean starting tree and handoff hashes. Preserve original files, index, HEAD and visible integration tip until existing delivery.
- [ ] Reject same-checkout active or blocked overlap, unknown isolation, changed base, alias or symlink escape, unauthorized rename, deletion, mode change and runner writes outside scope. Reject a mismatched submitted delta even after successful tool admission.
- [ ] Record an authorized in-scope extension once with exact paths, reason and time. Reject concurrent competing claims, late requests after handoff and out-of-scope paths without partial effects. Update enforcement and permission documentation together.
- [ ] Without the Phase 6 host exception, prove zero additional worktrees or refs and preserve eligible single-coder execution. With admission, demonstrate serialized setup and receipt-bound retirement of each owned worktree and private ref. Preserve dirty, busy, unowned and ambiguous resources. Cover extra checkout and ref policy in enforcement and permission docs.
