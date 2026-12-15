# 06: Make the conversation the default across all six workflows

**What to build:** Unify the five integrated journeys in Prototype A and rehearse switching workflows. Covers stories 1, 2 and 9–12.

**Blocked by:** 01, 02, 03, 04, 05

**Status:** pending-dependencies

Use the feature spec's shared activity contract, Prototype A and both testing boundaries. Implementation requires separate release under contracts/decisions.md.

- [ ] Browser starts in the conversation with all six explicit choices. Exercise each integrated journey including direct UC-05 entry, the booking rehearsal, controlled labels, inspector and unsupported follow-ups. Invalid fields or free text cannot trigger an unintended action.
- [ ] At desktop and 390 px check sidebar access, chronological thread, inline evidence, composer, keyboard disclosure, focus retention and readable errors. No page overflow or hidden approval controls.
- [ ] Run the shared HTTP/SSE and browser failure matrix across all workflows. Switch while a result is delayed. Late frames and foreign reads cannot cross threads. Verify no polling, leaked secrets, repeated commands or fabricated activity. Keep existing clients working.
