# 03: Clarify an issue and inspect the recommendation

**What to build:** Submit UC-01 and answer missing-information prompts in the thread. Covers story 6.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Use the feature spec's shared activity contract, Prototype A and both testing boundaries. Implementation requires separate release under contracts/decisions.md.

- [ ] Browser rejects incomplete required input, then shows observed assessment activity, a requested clarification and its answer on the same task, followed by recommendation, impact and verified evidence where supplied.
- [ ] Controlled HTTP/SSE checks a new answer operation, refused stale answer, invalid evidence, withheld excerpt and provider timeout. Preserve uncertainty without automatic retry. No repair dispatch, invented evidence or consent.
