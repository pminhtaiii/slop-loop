# 01: Follow confirmed repair steps during long waits

**What to build:** Follow the repair in the conversation without guessing what a silent agent is doing. Covers stories 1 and 2.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Use the feature spec and contracts/decisions.md with context/studio.md. Verify in controlled Studio browser journeys at 1280px and 390px against HTTP and activity events. Implementation requires separate release.

- [ ] Hold a Calculator run after admission. Show acceptance and elapsed time since the last observed update, advancing in seconds without new rows or inferred execution. Reset on new evidence only. Freeze while paused or terminal and clear timers on view exit.
- [ ] Render observed investigation, baseline, plan, patch, verification and review events in owner order where available. Show failure distinctly. Label an active operation only with explicit current evidence. With no details show “Waiting for an update”. Never invent file reads or commands.
- [ ] Expand a step with the keyboard to see its safe summary as text. Preserve focus and expansion through ticks and updates. At both widths communicate state without relying on color.
- [ ] Replay duplicate and older snapshots without extra rows or regression. On stream loss or timeout show uncertainty and offer existing status recovery without resubmission. Reattach only matching activity. Clear history on operator change.
