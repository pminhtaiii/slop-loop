# 04: Inspect and recover an existing task

**What to build:** Select a UC-04 task and see which recovery actions its owner permits. Covers story 7.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Use the feature spec's shared activity contract, Prototype A and both testing boundaries. Implementation requires separate release under contracts/decisions.md.

- [ ] Browser shows current state and allowed pause, resume, compact or recovery controls. Explicit supported action refreshes authoritative state. Resume preserves task identity and separates any new run. A denied or unavailable action gives a reason.
- [ ] Controlled HTTP/SSE checks stale or foreign task, interrupted action and backend mapping loss. Refresh cannot replay a mutation, release a hold, reset task limits or claim recovery from activity alone.
