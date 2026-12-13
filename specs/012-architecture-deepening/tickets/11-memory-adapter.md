# 11: Replace duplicated in-memory state logic

**What to build:** Run the approval fake on 05's storage interface using the complete trusted replay behavior from 02, substituting only in-memory record storage.

**Blocked by:** 02, 05

**Status:** pending-dependencies

Source: specs/012-architecture-deepening/spec.md, story 11 and Testing Decisions. Planning only; specs/012-architecture-deepening/contracts/decisions.md governs release.

- [ ] Run state-port-v02-parity across both adapters for claim, confirmation, settlement, duplicate replay, malformed evidence and stale writes. Compare returns, refusals and visible effects, not private layout.
- [ ] Approval mock fixtures retain decisions and refusals; fresh instances share no mutable state and memory operations create no durable records. Remove the duplicate transition implementation.
- [ ] Keep process-restart checks exclusively file-backed under ADR-0007. Reopen interrupted state and verify one settlement, not a second launch.
