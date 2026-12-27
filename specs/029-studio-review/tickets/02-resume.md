# 02: Resume only the unfinished reviewer

**What to build:** Keep each reviewer’s saved work through interruption.

**Blocked by:** 01

**Status:** pending-dependencies

Part of #644 on map #641. See specs/029-studio-review/spec.md (story 2) and contracts/decisions.md in that feature. Released for source and controlled tests. Verify through Studio browser and authenticated HTTP with temporary Git, real local checkpoints and controlled model and runner responses.

- [ ] Interrupt after either role finishes. Reopen idle, then explicitly resume only the unfinished role with its saved context and budget. Verify zero repeated completed calls in either order.
- [ ] Recover both completed results without dispatch. Reject duplicate resumes, changed identity and expired permission without double effects.
- [ ] On timeout with uncertain usage, missing context or corrupt evidence show a hold. Preserve valid peer progress and prevent automatic retries or exposure of private data.
