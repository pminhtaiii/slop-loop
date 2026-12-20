# 03: Explain a repair that stops before completion

**What to build:** Show the last confirmed repair milestone and missing evidence using controlled owner histories in the existing Studio repair view.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

See story 3 and the implementation and testing decisions in ../spec.md. Apply ../contracts/decisions.md.

- [ ] Compare available authorized sanitized evidence for the reported failure to controlled HTTP histories. If absent, record unknown cause. Distinguish no baseline, failed reproduction, patch only, failed checks, missing review, approval hold and lost receipt. Show next safe action without a new start.
- [ ] Only a matching terminal owner result with reproduced defect, passing targeted and required regression checks, required approvals and accepted current review displays completed. Reopen and replace the patch in browser tests. Stale checks or contradictory receipts cannot restore completion.
