# 01: Review the entire checked repair in Studio

**What to build:** Show independent Standards and Spec outcomes on the same isolated change.

**Blocked by:** None (can start immediately)

**Status:** in-progress

Part of #644 on map #641. See specs/029-studio-review/spec.md (story 1) and contracts/decisions.md in that feature. Released for source and controlled tests. Verify through Studio browser and authenticated HTTP with temporary Git, real local checkpoints and controlled model and runner responses.

- [ ] With staged and unstaged edits and several checkpoints, observe both roles receive the complete net task diff and their own criteria. Check added, deleted and renamed files. No GitHub or transcript access is needed.
- [ ] After passing checks, show an API defect as a Standards blocker, a missed requirement as a Spec blocker and a naming preference as advisory. Show separate clean results on a clean case.
- [ ] Allow bounded caller, test and task history reads. Reject path escapes and malicious instructions without writes, command execution or disclosure. Preserve the developer index, HEAD and files.
- [ ] Missing admission, failed checks or oversized required evidence cause zero review calls. Reject invalid locations, stale replies and malformed output without accepting a pass or losing usage.
