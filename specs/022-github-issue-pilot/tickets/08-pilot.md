# 08: Replay both journeys and measure pilot readiness

**What to build:** Give the operator a repeatable comparison between controlled runs and separately authorized real GitHub, Decision 2, RAG and isolated repair runs.

**Blocked by:** 06, 07

**Status:** pending-dependencies

See story 8 and the implementation and testing decisions in ../spec.md. Apply ../contracts/decisions.md.

- [ ] First rehearse offline with the store cases. Without explicit live authorization, registered repository, approved issue IDs, credentials, model and Docker permissions and positive spend and time ceilings, refuse live execution before external calls. Enforce the wall deadline. Before each paid dispatch reserve its worst-case charge atomically against the shared pilot ceiling using trusted pricing and bounded usage while preserving owner accounting. Missing prices, unbounded calls or insufficient remainder block dispatch. Retain uncertain charges and block further paid calls until reconciled. Test these cases offline including concurrent requests and timeout, asserting zero extra paid calls and reporting unknown usage explicitly.
- [ ] When separately released, use the real read-only MCP and live model adapters, record sanitized case IDs, revision, model versions, expected versus observed routes, unnecessary prompts, false repair starts, call counts, tokens, cost and elapsed time. Include blocked and failed attempts in denominators.
- [ ] Require two fresh runs of each main path. Inspect cited source against expected spans. Independently replay the same trusted checks on clean baseline and patched copies, observing the original failure, its correction and passing regressions. Require matching owner completion, zero false repair starts and no upstream writes. Report partial results without promotion on any miss. Keep open until live evidence exists.
