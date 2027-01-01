# 02: Identify working threads in Recent threads

**What to build:** Bind a small rotating ring to each observed working thread independently of selection.

**Blocked by:** None (can start immediately)

**Status:** in-progress

See specs/036-studio-unified-chat-ux/spec.md stories 3–4, “Working threads” and Testing Decisions. Implementation release under contracts/decisions.md. Add independent controlled Chrome coverage at /conversation/thread on the Studio host in English and Vietnamese at desktop and mobile widths. Preserve protected evidence.

- [ ] With a held request, show one 13px rotating ring in the leading icon position and a localized accessible status on its history row. Search, hide, reopen and switch between equal titles without shifting text or transferring activity. Test two observed requests resolving out of order.
- [ ] Detach a stream, disconnect or lose confirmation. Clear its active indication, preserve uncertainty and reestablish it only on fresh observation. An independently observed outstanding request retains its own ring. Switching never cancels or starts extra polling.
- [ ] Check idle, waiting for input, success, failure, timeout, interruption, requested versus confirmed stop and recovery. Restore the ordinary icon when inactive. Do not claim an unconfirmed outcome. Project or operator reset removes stale indications even if late events arrive.
- [ ] Verify static reduced-motion treatment, keyboard names and mobile reopen. No spinner in chat or new entry for unlisted local work.
