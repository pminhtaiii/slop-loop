# 04: Start Fix bug from one natural-language message

**What to build:** After selecting a prepared project, describe a bug in one composer. Ask for missing facts in chat and start the repair exactly once. Covers stories 7 and 8. Prioritize this for the Calculator demonstration.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Use the feature spec and contracts/decisions.md with context/studio.md and the existing Studio intake tests. Verify controlled browser journeys at 1280px and 390px with HTTP, extraction and owner call counts. Implementation requires separate release.

- [ ] In prepared Fix bug show one keyboard-accessible multiline composer. No separate goal, observed, expected, check, acceptance, reference or technical ID fields on initial display, clarification or failure. Retain target identity and notice that Send uses extraction and may start work. Hidden form state cannot route Send. Existing structured clients and non-picker console still work.
- [ ] Send “Fix division by zero. The calculator crashes. Show a clear error instead.” With a permitted controlled extractor and configured reproduction, show the three validated facts and target, observe one extraction, zero classification calls and one matching repair start. Check the owner received the configured reproduction and quoted expected behavior as its criterion. Duplicate Send cannot repeat execution.
- [ ] Omit the last sentence. Ask only for the missing expected behavior with zero starts. Accept that sentence in the same composer and draft with one additional bounded extraction and one start. For still incomplete, conflicting or invalid quotes offer a fresh description after confirmed refusal without looping or starting. Never invent missing facts.
- [ ] Protected text stays local to the host with no provider call. Missing provider, timeout, invalid output or cancelled extraction gives actionable inline feedback with zero starts, including late responses. Preserve text permission and size limits. A chat reply never grants approval.
- [ ] On confirmed pre-admission expiry retain the same operator's unsent description for review, require explicit reselection and Send, discard stale extracted facts and observe one start bound to the new selection. Clear content on operator change. On uncertain admission hold new starts and reconcile the original key via Check status without another copy or dispatch.
