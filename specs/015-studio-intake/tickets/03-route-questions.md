# 03: Ask a repository question in Auto

**What to build:** Route a clear question for a selected question-capable target. Keep repair manual until the repair route is enabled. Covers stories 4 and 6.

**Blocked by:** 01

**Status:** pending-dependencies

Use specs/015-studio-intake/spec.md and contracts/decisions.md in that feature. Verify through Studio browser and controlled HTTP/SSE journeys with simulated providers. Implementation requires separate release.

- [ ] With Auto enabled and visible, a clear question makes one Gemini call with all three decisions and one explicit-target UC-02 start. Show cited evidence or explicit insufficiency. No Groq extraction or repair start. Manual mode bypasses Gemini.
- [ ] Exercise at and below both 0.90 gates and the completeness cutoff, ties, other, mixed and negated requests, malformed scores, quota, disabled policy and timeout. Uncertain input asks for clarification or offers manual choice. Before ticket 04 a clear repair offers explicit Fix bug only.
- [ ] Reject invalid origin, wrong operator, oversized or protected input before provider work. Inspect outbound data and metering. Check target change during routing, duplicate requests, key conflicts, lost admission response and SSE replay. No repeated dispatch or unauthorized disclosure.
- [ ] An active workflow reply bypasses routing. Manual choice remains available after pre-start failure and an unknown admission blocks retry until resolved.
