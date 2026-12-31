# 01: Read and navigate Studio A on desktop and mobile

**What to build:** Apply Studio A to the existing thread and controls while retaining real project, history and composer behavior.

**Blocked by:** None (can start immediately)

**Status:** in-progress

See specs/036-studio-unified-chat-ux/spec.md stories 1–2, “Surface and appearance” and Testing Decisions. Implementation release under contracts/decisions.md. Add independent controlled Chrome coverage at /conversation/thread on the Studio host in English and Vietnamese at desktop and mobile widths. Preserve protected evidence.

- [ ] Reach a real thread through sign-in, search by title, switch and return to an unsent draft. Verify selection, full accessible title and truncation for long Vietnamese and English titles. No demo controls or invented times.
- [ ] At 1280px verify the specified palette, sidebar and content widths, title font, icon spacing, rounded selection, Arial conversation and activity sizing, line height and monospace code. Capture both viewport sizes with long code and prose. No page-level horizontal overflow or obscured actions.
- [ ] At 390px open and dismiss the sidebar by keyboard, check modal focus isolation and focus return, and submit through the pinned composer. At 720px and 721px verify the specified switch in sidebar behavior. Verify font fallback with primary fonts unavailable.
- [ ] Exercise existing language, recovery, approval and stop controls with keyboard focus visible. Keep disabled controls disabled and local project compact progress expandable. Verify unchanged request effects.
