# 06: Centralize approval control writes

**What to build:** Use 05's serialized storage operations for approval updates rather than an independent control-file writer.

**Blocked by:** 05

**Status:** pending-dependencies

Source: specs/012-architecture-deepening/spec.md, story 6 and Testing Decisions. Planning only; specs/012-architecture-deepening/contracts/decisions.md governs release.

- [ ] Trace approval-journal-control and StatePortStore.writeControl lock ownership before editing. Record whether contention is reproducible; do not assume a race.
- [ ] Through approval and public task operations exercise a valid write, competing stale decision and already-locked path with bounded completion: no deadlock, stale overwrite or lost accepted update.
- [ ] After injected write failure the previous control remains readable on file reopen, with existing refusal/error semantics. No raw approval control write remains outside the storage owner.
