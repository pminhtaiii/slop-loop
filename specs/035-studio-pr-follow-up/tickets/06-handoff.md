# 06: Promote a reviewed draft and stop monitoring

**What to build:** Use reconciled feedback and fresh verification to hand the PR to developers without merging.

**Blocked by:** 05

**Status:** done

Part of #648 under #641. See specs/035-studio-pr-follow-up/spec.md stories 2, 3, 8, 12–14 and contracts/decisions.md. Controlled implementation authorized in contracts/decisions.md. Add independent Unified Chat browser and authenticated Studio HTTP coverage using temporary Git repositories and controlled GitHub, provider and runner responses.

- [x] Prove a clean first pass requires no repair. Block on stale reviews, late findings, pending or failed checks, conflicts, unknown mergeability and developer-only gates. Resume after observed human approval.
- [x] Confirm one ready transition on a clean draft, including the proven no-CI case with local-only disclosure. Monitor-only reports eligibility. External promotion ends the watch without a false success claim.
- [x] Inject head drift, lost acknowledgement and new checks triggered by promotion. Report actual state and remaining risks. Never duplicate promotion or merge.
- [x] After handoff observe zero further polls until explicitly requested. Reconcile new comments on follow-up, preserve limits and end without demotion or a second ready mutation.
- [x] Recheck policy at handoff. With empty checks, permit a verified owner declaration with complete evidence and withhold promotion on missing, stale or contradicted proof.

Controlled acceptance on a39a4d1a. The merger verified all 32 HTTP and browser scenarios and five independent challenges. A late developer hold cancelled promotion. External promotion remained correctly attributed across restart with no further polling. Live GitHub behavior remains unverified.
