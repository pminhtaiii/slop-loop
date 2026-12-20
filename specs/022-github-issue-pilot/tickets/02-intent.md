# 02: Preview a safe recommendation in Studio

**What to build:** For a supplied synthetic report, show a read-only pilot recommendation through Studio HTTP and the browser. Reuse the existing Auto decision vocabulary without changing manual or Auto behavior.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

See story 2 and the implementation and testing decisions in ../spec.md. Apply ../contracts/decisions.md.

- [ ] Use one shared Decision 2 evaluation for choice, scope and completeness. Validate finite normalized scores. At or above 0.90 question and scope and 0.70 positive question completeness, recommend a question. Explicit affirmative repair needs 0.90 for all three and remains a candidate for assessment only.
- [ ] Route mixed, low-confidence, contradictory or withdrawn intent to bounded assessment. A clear unsupported request stops visibly. Test exact thresholds and just below. No dispatch in preview, including instructions embedded in comments.
- [ ] Denied text makes zero calls. Malformed, timed out or over-budget evaluation shows a blocked reason with safe manual fallback. Check cancellation, redacted accounting and one request per accepted replay key. Use injected responses until live release.
