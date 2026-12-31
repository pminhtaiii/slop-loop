# 05: Reply to verified findings and settle review conversations

**What to build:** Use the confirmed successor and approved thread actions to explain corrections and settle individual findings.

**Blocked by:** 04

**Status:** done

Part of #648 under #641. See specs/035-studio-pr-follow-up/spec.md stories 5, 6, 11 and contracts/decisions.md. Controlled implementation authorized in contracts/decisions.md. Add independent Unified Chat browser and authenticated Studio HTTP coverage using temporary Git repositories and controlled GitHub, provider and runner responses.

- [x] Observe a single commit-linked reply with evidence after green checks and a single authorized resolution after confirmed reply. Verify no duplicate after interruption between actions.
- [x] Withhold actions on stale, edited, disputed, unauthorized or unrelated threads. Keep new feedback visible. Verify a general comment without resolution support can be settled by confirmed response or developer decision.
- [x] Simulate ambiguous replies, permission loss, new head and resolution failure. Report partial effects, reconcile without replay and never bulk-dismiss.

Controlled acceptance on 4e09506d. The merger verified nine feedback HTTP scenarios and Unified Chat. A new participant after intent recording prevented resolution even after the activity reverted and the watch restarted. Live GitHub behavior remains unverified.
