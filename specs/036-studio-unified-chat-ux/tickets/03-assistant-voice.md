# 03: Read one assistant voice across handoffs

**What to build:** Present existing public commentary as one conversation while preserving access to confirmed assignment evidence.

**Blocked by:** None (can start immediately)

**Status:** in-progress

See specs/036-studio-unified-chat-ux/spec.md stories 5–6, “Voice and evidence” and Testing Decisions. Implementation release under contracts/decisions.md. Add independent controlled Chrome coverage at /conversation/thread on the Studio host in English and Vietnamese at desktop and mobile widths. Preserve protected evidence.

- [x] Drive confirmed investigation, edit, review and reassignment, including a transition without tools. Default prose has no speaker or System routing rows. Expand details by keyboard to find only confirmed roles, objectives and transitions in order. Keep expansion across updates.
- [x] For admitted partial text verify a single localized Draft marker, prefix continuity and one settled message. Try buffered, denied, stale, interrupted, disconnected and switched turns. No duplicate text, replayed draft, private data or unsupported attribution.
- [x] Keep failure, approval, stop, partial history, citations, review evidence and final delivery independently reachable. Verify zero extra provider or mutation requests and unchanged local parallel activity.
- [x] Add independent browser coverage. Resolve the protected assertion conflict in contracts/decisions.md before acceptance. Obtain separate explicit permission before modifying any existing test or fixture. Retain checks for confirmed assignments and preview binding.
