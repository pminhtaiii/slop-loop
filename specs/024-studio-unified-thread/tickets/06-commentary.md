# 06: Stream public specialist commentary without changing outcomes

**What to build:** Use the assignments and reconnect behavior from 05 to display incremental public text during a permitted specialist turn.

**Blocked by:** 05

**Status:** pending-dependencies

Cover stories 8, 10, 12 in ../spec.md. Use the Studio browser and HTTP/SSE checks with controlled owners in Testing Decisions. Apply ../contracts/decisions.md.

- [ ] Feed split provider chunks through an admitted controlled adapter. Observe a public prefix before completion, attributed to the current role. Replace with confirmed text once. No extra call for narration or typing simulation.
- [ ] Drop stale, malformed, unbound or wrong-turn previews. On disconnect, cancellation or handoff clear drafts and replay confirmed events only. No reasoning, raw proposal, credentials or private prompt in UI or history. Drafts cannot trigger actions or settle outcomes.
- [ ] For buffered or disabled streaming retain authentic activity and the final validated response. At timeout, HTTP 429 or missing usage show a factual interruption and check owner accounting including reservations for unknown usage and no double settlement.
