# 02: Preview the exact outgoing repair and GitHub destination

**What to build:** Turn an explicit PR request and a confirmed Phase 4 delivery into an editable, read-only Unified Chat preview.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Part of #646 under #641. See ../spec.md stories 3–6 and ../contracts/decisions.md. Planning only until separately released. Add independent Unified Chat browser and authenticated HTTP checks with temporary Git repositories, a local bare remote and controlled GitHub CLI, provider and runner responses.

- [ ] Use existing Phase 4 receipts after scratch cleanup. Local-only instructions never contact GitHub. Missing CLI, invalid authentication, wrong task, missing evidence and ambiguous intent leave local delivery intact. Keep credentials out of model inputs, workspace and UI.
- [ ] Exercise explicit remote and base, configured gh-merge-base, default main or master, and multiple remotes. Show clarification for ambiguous destinations. Block contradictory push URLs, missing explicit branches, occupied heads and denied access without remote writes.
- [ ] For a proven single clean commit show account, visibility, repository, branches, exact diff, history, verification and draft text inline. Edit target or text and observe a refreshed preview. Reject stale previews. Keep only the project beneath the composer.
- [ ] Hold inherited changes, extra ancestors, stale receipts and divergent bases for ticket 03. Confirm no push, fork or PR calls through this slice.
