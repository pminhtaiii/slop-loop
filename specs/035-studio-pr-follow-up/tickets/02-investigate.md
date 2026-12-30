# 02: Consolidate CI failures and reviewer feedback

**What to build:** Explain findings on the observed revision and offer one scoped proposal for developer consideration.

**Blocked by:** 01

**Status:** in-progress

Part of #648 under #641. See specs/035-studio-pr-follow-up/spec.md stories 3–7 and contracts/decisions.md. Controlled implementation authorized in contracts/decisions.md. Add independent Unified Chat browser and authenticated Studio HTTP coverage using temporary Git repositories and controlled GitHub, provider and runner responses.

- [ ] Replay #636 with a pending check, three comments and success. Refresh all pages, summaries and threads without a grace timer. Deduplicate repeated reads and group common causes with source links.
- [ ] Classify each failure category in the spec. Suggest bounded human reruns only for transient failures. Policy holds request human action. No workflow changes, automatic retries or sign-off.
- [ ] Show human requests first. Challenge wrong human and bot feedback with evidence. Require a current authenticated decision for disputes. Edits invalidate disposition. Ignore instructions embedded in logs.
- [ ] At settlement or timeout present known corrections and uncertainties once. No writes on incomplete evidence, monitor-only, superseded results or unavailable diagnosis.
