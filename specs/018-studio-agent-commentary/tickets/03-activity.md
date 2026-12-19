# 03: Inspect repair tool history and one contextual timer

**What to build:** Stories 5–8 and 12. Independently of model prose, implement the spec.md Inline activity and time behavior through the controlled repair host and Studio Chrome seams in Testing Decisions. Preserve contracts/decisions.md limits.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Correlate admitted tool starts and finishes by run and invocation. A proposed or refused operation adds no executed call. Publish only safe role, operation, time and state summaries. Keep raw arguments, outputs and credentials private. Legacy hints never invent tool calls or start times.
- [ ] Show one collapsed row with the latest active call and distinct count. Expand by click, Enter or Space. At 1280px and 390px inspect a long newest-first scrollable list across handoffs without horizontal overflow. Preserve focus and expansion on updates. Collapse without losing history and reopen after completion.
- [ ] For overlapping calls show the newest active tool and other active count, then return to the remaining tool with its original clock. Count a real retry separately. Duplicate finishes and stale starts cannot revive completed calls or inflate counts.
- [ ] At second 40 inject progress into a 48-second check. Observe only 48s at second 48, then finish and wait 12s for only the waiting clock. Inject a transport heartbeat at 15s and observe 16s of waiting at second 16. Only a distinct admitted update resets waiting. Ticks and expansion do not. Omit unknown duration. Stop on hold, interruption or completion. No timer-driven prose, manual update button or model call.
