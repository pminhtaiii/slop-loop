# G-LIVE / G-QUALITY planning validation and independent review evidence

Date: 2026-12-09 (Asia/Saigon). Planning amendments authored and repaired under coordinator orchestration; both independent review lanes ran on the coordinator's inherited model. This records planning quality (`G-PLAN`) only; `G-IMPLEMENT` (`T036`–`T040`) and `G-LIVE`/`G-QUALITY` (`T041`) remain separately gated.

## Current candidate

- Base HEAD: `6e092a602528f68660202e19b50bff3f1024e09b` (`development`); branch: `feat/rag-live-quality-acceptance`.
- [Declared-file snapshot](live-quality-planning-snapshot.json): `17` inputs covering [ADR-0008](../../../docs/adr/0008-read-only-target-repository-questions.md), [GLOSSARY.md](../../../GLOSSARY.md), all Feature 008 planning documents (`spec.md`, `plan.md`, `research.md`, `data-model.md`, `quickstart.md`, `tasks.md`), and all 9 files under `contracts/`. Verified `17/17 unchanged` before and after both R2 reviews and at handoff.
- Snapshot file SHA256: `27a8ed7ad3e5eff3521b56a16ae87a2cef3a35c12f1c68889b1f6081f0a82d92`.
- Snapshot intentionally excludes review reports and this checklist to avoid self-referential hashes.

## Review lanes

| Lane | Assigned reviewer identity | R1 | R2 current verdict |
| --- | --- | --- | --- |
| Standards / architecture | `Standards Architecture Reviewer` (`930b147b-448c-49af-8f97-bcbeb01cac39`) | [1 P0, 3 P1, 1 P2](live-quality-standards-r1.md) | [No findings](live-quality-standards-r2.md), format valid (`0 P0 \| 0 P1 \| 0 P2`), substantive pass |
| Testability / edge cases | `Testability Edge Cases Reviewer` (`b317219b-566f-47b3-bfe1-c6aed333eaf4`) | [6 P1, 2 P2](live-quality-testability-r1.md) | [No findings](live-quality-testability-r2.md), format valid (`0 P0 \| 0 P1 \| 0 P2`), substantive pass |

- Standards R2 report SHA256: `bb6b6ad83157389a12ce632d872bfee4f0ea6926dd215466f9f50bdcbbd1d37d`.
- Testability R2 report SHA256: `bb6b6ad83157389a12ce632d872bfee4f0ea6926dd215466f9f50bdcbbd1d37d`.

## Repairs resolved in R2

All R1 findings were addressed across `plan.md`, `contracts/decisions.md`, `contracts/runtime-integration.md`, `contracts/evaluation.md`, and `tasks.md` (`T036`–`T040`):

- **`ARCH-COUNT-01` & `TEC-004` (`:countTokens` metering, `question-host.ts` wiring, payload alignment & safety headroom)**: Made `QuestionBudgetLedger.runModelCompilation` (`budget.ts`, `budget-ledger-reservations.ts`) async-capable so local selection (`Math.ceil(utf8Bytes / 3)` within `0.85 * maxInputTokensPerCall` optional-context headroom) and one `countRequestExact` call (`:countTokens` over `buildGeminiWireRequest`) both execute inside the ledger's metered compilation reservation; placed `countRequestExact` on `QuestionRequestTokenCounterV1` (`counter.kind: 'exact-provider'`), forwarded/digested in `question-host.ts`, fail-closed at `tier: 'host'` if absent, with explicit `cancelled > elapsed-deadline > owner-unavailable > context-limit` precedence.
- **`POLICY-RATE-01` & `TEC-001` (`rateLimitWaitMs` exclusion, outer deadlines & propagation seam)**: Executed intra-turn and inter-case pacing outside `runModelCompilation` and `reserveModelCall().execute()`, added `maxElapsedMsTask + maxPacingWaitMs` outer live deadline headroom while keeping `BudgetReservationEngine` strictly on `maxElapsedMsTask` active time, pinned Pacific-Time (`America/Los_Angeles`) midnight RPD resets plus separate `:countTokens` RPM pacing, and propagated `rateLimitWaitMs` and verified `turnUsage` optionally via `QuestionInvestigationRun` (`graph-types.ts`, `graph.ts`, `question-host.ts`) into `runner.ts` without modifying `QuestionResultV1`.
- **`SEAM-SNAP-01` & `TEC-006` & `TEC-008` (Verified snapshot seam, `checkBindingBounded` & `rebind`)**: Removed `mtimeMs` (keeping two-pass `lstat` `isFile`/`isSymbolicLink`/`size`, `realpath`, and `sha256` over unchanged `WorkspaceFilesystemPort`), specified O(1) sealed-lease `checkBindingBounded` attestation avoiding `4 * N^2` `scan-limit` exhaustion during `readSnapshotFile`, added `inspectBinding()` + `sourceRegistry.replace(...)` for explicit `rebind`, and included empty/all-excluded and `containsProtectedContent` tests in `T036`.
- **`EVAL-SHARED-01`, `EVAL-SPEC-01`, `TEC-002`, `TEC-003`, `TEC-005`, `TEC-007` (Evaluation seams, multi-call `turnUsage`, HTML security & campaign checkpoints)**: Removed `eval/questions/shared.ts` from `T038`/`plan.md` (preserving controlled shared evaluation intact); updated `compare.ts` (`makeRow`) to consume verified `turnUsage` for multi-call live totals; matched `QuestionEvaluationRuntime.kind` (`controlled` | `live`) to `tier` and `profile.purpose`; admitted `65,536`-byte live turn text, `heldOutIsolation` attestation, and `heldOutBinding`; enforced `model-assisted` rejection and human verdicts for all `tier: 'live'` cases; pinned mid-case `429`/RPD discard-and-resume, config-mismatch refusal, `--smoke`/`--cases`, `controlledLimitsEvidence` summary, single-line `rationale` normalization, and XSS-safe HTML escaping; updated `plan.md` header to `feat/rag-live-quality-acceptance` (`2026-12-09 amendment`).

## Checks and disposition

- `node scripts/agents/planning-workflow.mjs validate --dir specs/008-retrieval-augmented-generation`: passed (`Status: passed`).
- `node scripts/agents/agent-context.mjs verify --snapshot specs/008-retrieval-augmented-generation/checklists/live-quality-planning-snapshot.json`: `17/17 unchanged`.
- `node scripts/agents/planning-workflow.mjs evaluate-review` on both R2 reports: valid, passed, `0 P0 | 0 P1 | 0 P2`.
- `node scripts/ci/check-context.mjs`, scoped Prettier check, `git diff --check`, and `< 20,000`-byte staged file size check on `docs/adr/0008-read-only-target-repository-questions.md` and `GLOSSARY.md`: passed.

**`G-PLAN` passed** on this candidate. **`G-IMPLEMENT` (`T036`–`T040`) and `G-LIVE`/`G-QUALITY` (`T041`) remain unreleased; zero code edits under `src/`, `eval/`, `tests/`, and zero live API calls were made.**
