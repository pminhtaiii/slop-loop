# 03: Attribute model and tool calls

**What to build:** Nest coder model and repository tool invocations under 02 step scopes for story 3 of specs/013-langsmith-tracing/spec.md.

**Blocked by:** 02

**Status:** pending-dependencies

- [ ] Exercise controlled generation and repository operations in the workflow. Match every actual call including retries to a distinct timed llm or tool child of the invoking step. No call means no span.
- [ ] Check token counts against the fixture; omit missing or invalid counts. Verify sanitized success and failure summaries, unchanged return values and identical thrown errors without exporting arguments or messages.
