# 05: Follow assignments and recover live activity

**What to build:** Observe the text repair from 02 as it happens, using controlled owner transitions independent of the combined approval UI.

**Blocked by:** 02

**Status:** pending-dependencies

Cover stories 8, 9, 12 in ../spec.md. Use the Studio browser and HTTP/SSE checks with controlled owners in Testing Decisions. Apply ../contracts/decisions.md.

- [ ] Before the final response, observe authenticated activity and visible System assignments with purpose. Show Investigator, Coder and Reviewer only on confirmed transitions. Cover return to Coder and an early failure with no Reviewer. Inspect role-specific requests for bounded tools and a read-only review with requirements, diff and checks but no private coder conversation.
- [ ] Collapse routine calls, expand ordered tool history and show current work, available timing, failures and holds outside collapsed rows. Do not invent steps, durations or model calls.
- [ ] Switch away, reopen and disconnect mid-run. Replay by scoped ID and contiguous sequence. Deduplicate, mark gaps partial and withhold out-of-order updates. On expiry reconcile or report unknown. Reject foreign reads. No new start, decision or resume.
- [ ] Request stop through an available owner control. Show pending until confirmed and retain uncertain or completed effects on races. If unsupported explain the limitation. Closing the stream alone never cancels work.
