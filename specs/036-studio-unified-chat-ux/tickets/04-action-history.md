# 04: Keep completed actions between assistant updates

**What to build:** Group actual tool results around durable messages and keep the current work visible under the newest update.

**Blocked by:** None (can start immediately)

**Status:** in-progress

See specs/036-studio-unified-chat-ux/spec.md stories 7–9, “Timeline” and Testing Decisions. Implementation release under contracts/decisions.md. Add independent controlled Chrome coverage at /conversation/thread on the Studio host in English and Vietnamese at desktop and mobile widths. Preserve protected evidence.

- [ ] Demonstrate message A, two matched successes, message B and a running edit. Show “2 actions completed” between A and B and one text-only shimmering label below B. Expand the first summary by keyboard to inspect ordered labels and timings. Finish the edit and settle. Retain a separate singular group after B and remove live motion.
- [ ] Exercise zero calls, parallel calls, a call spanning B, errors, duplicates, stale or unmatched ends and invocation reuse after confirmed resume. Follow Timeline grouping exactly. No split on drafts or handoffs, no inflated totals, no empty count and no hidden failures. Show unresolved calls without claiming completion.
- [ ] Interrupt and resume from a contiguous cursor, switch away and return, and simulate a replay gap. Preserve confirmed groups and expanded state without duplication, identify partial observed counts and exclude missing evidence. Do not repeat operations. Verify reload against available evidence only.
- [ ] Check a 2.1s repeating left-to-right highlight with stationary text and no dot, ring or arrow. Verify static reduced-motion and forced-colors fallback. Waiting, disconnect, stop confirmation, failure and settlement end motion. Preserve focus and scroll while reading above the latest message and follow again on Latest.
