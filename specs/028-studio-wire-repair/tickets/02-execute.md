# 02: Run the coder and checks on saved task files

**What to build:** Show the result of checking an isolated repair through the configured pipeline.

**Blocked by:** 01

**Status:** pending-dependencies

Part of #641. See specs/028-studio-wire-repair/spec.md (story 2) and contracts/decisions.md in that feature. Verify through Studio browser and authenticated HTTP with temporary Git and controlled external services.

- [ ] Observe existing coder and runner calls on admitted files only. Checkpoint a scoped change and bind check evidence to that exact tree. Preserve developer HEAD, index and files.
- [ ] Reject unauthorized edits or exhausted budgets. Show a failed check distinctly from an unavailable runner and preserve progress without delivery.
