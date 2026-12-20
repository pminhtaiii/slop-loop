# 02: Keep failed activities visible beside expandable successes

**What to build:** Stories 3 and 4. Apply Inline activity grouping to the existing repair ledger. Follow spec.md and both Testing Decisions boundaries. Controlled implementation under contracts/decisions.md.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Replay two reads, one search, a failed check and a successful retry. Verify one collapsed group with correct counts, an exposed failure and a separate collapsed retry. Expansion reveals ordered sanitized details.
- [ ] Interleave roles, messages, holds and active, cancelled or unknown calls. No group crosses a boundary. Duplicate replay leaves counts unchanged and truncated history is marked partial.
- [ ] Use keyboard expansion and collapse on desktop and narrow Chrome. Preserve focus and expansion through a new success without overflow or a clock reset.
