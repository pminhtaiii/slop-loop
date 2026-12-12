# 12: Return checked question-session results

**What to build:** Give product and evaluation callers the same checked session results. Require separate explicit UC-02 runtime authorization before implementation.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Source: specs/012-architecture-deepening/spec.md, story 12 and Testing Decisions. Planning only; specs/012-architecture-deepening/contracts/decisions.md governs release.

- [ ] At the question-session interface compare controlled product and evaluation runs: valid cited answers and bound absence results agree. Reject invalid answers, changed absence queries and mismatched digests rather than returning unchecked success.
- [ ] Cancel before and during retrieval, expire before send and exhaust budget: retain typed stops, no subsequent work and one logical charge per chargeable operation, none for unstarted work. Reservation and settlement may be separate records.
- [ ] With controlled time, expire after dispatch with unknown usage and then deliver a late answer. Check result and ledger independently: the stop remains claim-free, no late evidence gains authority, no replay or duplicate charge occurs and the outstanding hold remains unresolved absent authorized reconciliation.
- [ ] Evaluation consumes checked results without duplicating validation. Gold data and independent grading stay in evaluation under ADR-0008; existing fixture grades remain unchanged. No target execution or live model claims.
