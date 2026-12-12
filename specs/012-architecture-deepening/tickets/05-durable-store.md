# 05: Establish the durable state-store interface

**What to build:** Let port tests exercise real durable transitions from seeded state without constructing private files.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Source: specs/012-architecture-deepening/spec.md, story 5 and Testing Decisions. Planning only; specs/012-architecture-deepening/contracts/decisions.md governs release.

- [ ] Through a test-only seed entry migrate representative valid, interrupted and malformed fixtures. Public claim, settle, replay and verification results match baseline, including refusal without partial mutation. No production caller can seed records.
- [ ] Separate lifecycle, settlement/replay and authority/verification from format and locking. Expose storage operations for atomic records and task serialization behind the port, not caller-selected paths. Existing callers stay green during expansion.
- [ ] Run parity and reopen a pre-change file fixture: identifiers, authority checks and settled outcomes survive. Preserve existing file-backed process restart tests and error behavior.
