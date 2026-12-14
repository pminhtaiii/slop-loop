# 02: Trace evaluation attempts and agent steps

**What to build:** Connect 01 to evaluation execution and UC-03 graph steps for story 2 of specs/013-langsmith-tracing/spec.md.

**Blocked by:** 01

**Status:** pending-dependencies

- [ ] Run a controlled evaluation through the service. Assert one root per execution and one child per invoked agent step with matching trace, parent, ordered ancestry and valid timing.
- [ ] Interleave two experiments, pause and resume one. Verify disjoint roots, no skipped-node spans, accurate failure or pause outcomes and no stale context after rejection. Compare results and control effects with tracing off.
- [ ] Replay successful start and continuation requests with identical keys and payloads. Return the stored receipts without adding executions, roots or children.
- [ ] Before importing the graph in an isolated controlled host, intercept and deny unexpected outbound traffic beyond the injected transport. Exercise actual graph steps with ambient LangSmith and legacy LangChain tracing enabled using fake keys. With host tracing off or true plus key and missing or invalid project, assert zero tracing traffic. With valid host settings assert only intended sanitized requests to the fake collector, no automatic spans or graph input canaries. Observe through pending export settlement and shutdown, without live network.
