# 07: Deliver one reviewed parallel fix from Unified Chat

**What to build:** Connect real repair events, conflict recovery and restart-safe review from 04–06 to the existing local delivery flow.

**Blocked by:** 04, 05, 06

**Status:** done

Part of #647 under #641. See specs/034-studio-parallel-repair/spec.md stories 1–11 and contracts/decisions.md. Planning only until released. Add independent Unified Chat browser and authenticated Studio HTTP coverage with temporary real Git repositories and controlled provider and runner responses.

- [x] Drive the full authenticated journey with overlapping writers, a failing combination, repair and restart. Observe compact accurate progress through both reviews, one verified delivery receipt and a single commit over the selected source with no private ancestors.
- [x] Compare captured inherited edits and approved repair changes with the delivered tree. Preserve subsequent developer edits, original checkout and unrelated refs. Require existing authority and equivalence or repeat checks and reviews on reconstruction. No fetch, push or PR.
- [x] Inject a moved target, stale verdict, failed check, cancellation and ambiguous delivery receipt. Hold without duplicate update or false success. Exercise a single-coder control and a verified parallel run with no extra wording provider available.

Independent controlled verification passed on 93226b3a. The [Chrome journey](../../../tests/runtime/integration/parallel-delivery.browser.mjs) follows both writers through correction, both reviews, restart and local approval. The [authenticated HTTP suite](../../../tests/runtime/integration/parallel-delivery.test.ts) verifies the delivered tree, developer edits, one receipt after an interrupted update, refusal paths and the single-coder control. These tests use real Git repositories with controlled model and runner responses.
