# 02: Inspect and decide a repair in conversation

**What to build:** Follow UC-03 from bug intake through the UC-05 decision and subsequent checks. Covers stories 4 and 5.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Use the feature spec's shared activity contract, Prototype A and both testing boundaries. Implementation requires separate release under contracts/decisions.md.

- [ ] Browser shows admitted target and bug, observed milestones, clarification if requested, failing check or explicit absence, proposed plan and available diff. Missing host refuses before effects. A new patch clears prior verification and review. Failed checks never display success.
- [ ] Open UC-05 directly or inline. Show all five summary elements and every exact page. Missing or changed page, count, request/control version or digest disables consent. Reload reads current owner state. No pending request means no decision.
- [ ] Controlled HTTP/SSE shows progress before the hold. No guarded effect before valid explicit consent. Submit the current digest and request version. Stale, duplicate, disconnected or timed-out decisions cannot repeat effects. Rejection never resumes. Only separately supported explicit continue or revise can proceed.
- [ ] Browser distinguishes applied patch, current checks, review and final outcome, including withheld detail. Replay cannot revive a superseded approval.
