# 06: Rehearse the live-model comparison offline

**What to build:** Prepare the separate evaluation protocol against actual role-aware inputs from 04. Rehearse with the controlled host independently of ticket 05. No live calls or provider spending.

**Blocked by:** 04

**Status:** pending-dependencies

Source: `specs/038-studio-project-memory/spec.md`, stories 10. Verify through the controlled runtime host under Testing Decisions. See `contracts/decisions.md` in the same feature. Planning only, separate implementation authorization required.

- [ ] Produce a frozen paired manifest for the evaluation.md scenarios with source digests, sampling, alternating order, three paired repeats, blinded grading keys kept outside prompts and sanitized output fields.
- [ ] Dry-run the integrated host with a network-denying transport. Show zero external calls and a clearly simulated report including paired metrics, disagreements and adjudication, incomplete pairs and negative quality or safety results.
- [ ] Prove missing or mismatched authority, unavailable pricing, timeout, cancellation, unsafe output and exhausted limits halt or invalidate the rehearsal as specified. Account for attempted calls and never replace failures. Keep real dispatch outside this ticket.
