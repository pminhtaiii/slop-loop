# 08: Replay both journeys and measure pilot readiness

**What to build:** Give the operator a repeatable comparison between controlled runs and separately authorized real GitHub, Decision 2, RAG and isolated repair runs.

**Blocked by:** 06, 07

**Status:** in-progress

See story 8 and the implementation and testing decisions in ../spec.md. Apply ../contracts/decisions.md.

- [x] First rehearse offline with the store cases. Without explicit live authorization, registered repository, approved issue IDs, credentials, model and Docker permissions and positive spend and time ceilings, refuse live execution before external calls. Enforce the wall deadline. Before each paid dispatch reserve its worst-case charge atomically against the shared pilot ceiling using trusted pricing and bounded usage while preserving owner accounting. Missing prices, unbounded calls or insufficient remainder block dispatch. Retain uncertain charges and block further paid calls until reconciled. Test these cases offline including concurrent requests and timeout, asserting zero extra paid calls and reporting unknown usage explicitly.
- [ ] When separately released, use the real read-only MCP and live model adapters, record sanitized case IDs, revision, model versions, expected versus observed routes, unnecessary prompts, false repair starts, call counts, tokens, cost and elapsed time. Include blocked and failed attempts in denominators.
- [ ] Require two fresh runs of each main path. Inspect cited source against expected spans. Independently replay the same trusted checks on clean baseline and patched copies, observing the original failure, its correction and passing regressions. Require matching owner completion, zero false repair starts and no upstream writes. Report partial results without promotion on any miss. Keep open until live evidence exists.

## Evidence through the batch review

Controlled verification at `b35a24b7` covers the shared budget, refusal before dispatch, concurrent reservations, timeout and recovery. Chrome exercised six cases and repeated both main paths with controlled owners. The first integrated run at `5fd4768e` lost the UC-02 response under load. The corrected host accepts a bounded operation deadline and reports interruption explicitly.

A separate Chrome run used read-only GitHub MCP against the six registered synthetic issues, the local lexical question service and controlled model transports. Across eight attempts the routes matched, with zero unnecessary questions and zero false repair starts. Both pricing answers cited all three expected files. The ambiguous and comment-resolved checkout attempts did not cover all expected source ranges. Both repair attempts stopped before opt-in. These observations count as partial evidence. Independent offline Docker replay reproduced 810 instead of 900 with two passing regressions.

No live generation, actual approval, accepted owner delivery or independent patched replay is recorded. The operator still needs confirmed free-only pricing and a bounded live window, a provisioned repair host bound to the store and the required approvals. Keep this ticket open.
