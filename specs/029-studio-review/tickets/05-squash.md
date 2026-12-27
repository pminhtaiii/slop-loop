# 05: Keep valid review evidence after a history-only squash

**What to build:** Distinguish equivalent local candidates from changed or uncertain results.

**Blocked by:** 01

**Status:** pending-dependencies

Part of #644 on map #641. See specs/029-studio-review/spec.md (story 5) and contracts/decisions.md in that feature. Released for source and controlled tests. Verify through Studio browser and authenticated HTTP with temporary Git, real local checkpoints and controlled model and runner responses.

- [ ] Supply an externally prepared equivalent squash with a different commit ID. Show both identities and equivalence evidence with zero extra reviews. Preserve original evidence and authority boundaries.
- [ ] Hold on changed starting tree, one-character candidate change, history-dependent evidence, changed requirements, revision-bound checks or uncertain equivalence. Reject drift during acceptance.
- [ ] Change only the original checkout and confirm the isolated verdict remains current. Perform no delivery, squash or publication.
