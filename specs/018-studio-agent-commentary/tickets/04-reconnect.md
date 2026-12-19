# 04: Restore the correct repair conversation after reconnect

**What to build:** Stories 1, 4–12. Reattach to an authorized live activity with the correction sequence from 02 and tool ledger from 03 together. Verify the spec.md replay and isolation rules through both Testing Decisions seams. No durable storage or broader access under contracts/decisions.md.

**Blocked by:** 02, 03

**Status:** pending-dependencies

- [ ] Disconnect Chrome during a controlled check. Observe continued host execution with identical owner calls and terminal outcome to a connected run. Reattach within the same authorized scope without resubmitting the repair, approval, resume or model turn.
- [ ] Replay a review rejection, fallback, handoff and interleaved tool events twice and out of order. Render each announcement and call once in source order. No stale event changes the final disposition, resets a newer clock or restarts a completed tool.
- [ ] At desktop and narrow widths restore available history and the active clock from original timing. Mark partial history when events are unavailable. Omit unknown durations. With no retained activity use existing authorized recovery facts only. Silence cannot produce success.
- [ ] Switch between concurrent runs and change operator during replay. Clear the old thread activity and ignore late data. Deny unauthorized replay at the host. Observe no foreign commentary, tool details, timers or controls in the new view.
