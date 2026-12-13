# 01: Centralize trusted context

**What to build:** Give outcome and reconciliation callers one trusted interpretation of stored dispatch evidence, including the memory fake.

**Blocked by:** None (can start immediately)

**Status:** done

Source: specs/012-architecture-deepening/spec.md, story 1 and Testing Decisions. Planning only; specs/012-architecture-deepening/contracts/decisions.md governs release.

- [x] First characterize confirmation before status persistence through both public ports: valid matching confirmation permits the same outcome and reconciliation as recorded dispatch, without another launch. Expect green before consolidation.
- [x] Compare missing, unrelated and stale attempts with baseline results: none supplies confirmation; terminal refusals do not mutate state. Preserve the distinct eligibility rules for each operation.
- [x] Both adapters derive these contexts from the same trusted-context module. Keep persisted IDs and public V02 names unchanged; run state-port-v02-parity.
