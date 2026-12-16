# 02: Start a repair from a description in Fix bug

**What to build:** Use the selected target and explicit Fix bug mode to describe, clarify and follow one custom repair. Covers stories 3, 7 and 8.

**Blocked by:** 01

**Status:** pending-dependencies

Use specs/015-studio-intake/spec.md and contracts/decisions.md in that feature. Verify through Studio browser and controlled HTTP/SSE journeys with simulated providers. Implementation requires separate release.

- [ ] A complete description reaches UC-03 once with the selected binding and three validated source spans. Zero Gemini calls. Show the submitted facts and target. Missing expected behavior prompts once before admission. A valid reply completes the same draft.
- [ ] Fabricated spans, changed targets, conflicting replies, unexpected fields, protected input, disabled provider, timeout or invalid output never start work. Preserve manual form access. Check bounded calls, cancellation and ignored late replies.
- [ ] Observe failure or explicit absence, plan, separate verification hold, current diff, checks and final outcome. Require current complete inspection and independent decisions plus explicit resumes. Chat assent, rejection, stale pages and approval alone never resume.
- [ ] Duplicate Send, mismatched key reuse, lost response and disconnect across completion never repeat execution. Reopen reads the same experiment. Unknown stays unknown until reconciled. No stale Pending on confirmed completion or success after failed checks.
