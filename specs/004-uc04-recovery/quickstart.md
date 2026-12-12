# Quickstart and Validation: UC-04

## Planning validation and current acceptance

Run from the repository root; these commands exist today and do not execute UC-04:

```powershell
node scripts/agents/agent-context.mjs assignment --uc UC-04
node scripts/agents/planning-workflow.mjs validate --dir specs/004-uc04-recovery
node scripts/agents/planning-workflow.mjs status --dir specs/004-uc04-recovery
node scripts/agents/planning-workflow.mjs review-brief --dir specs/004-uc04-recovery --role standards
node scripts/agents/planning-workflow.mjs review-brief --dir specs/004-uc04-recovery --role testability
node scripts/ci/check-context.mjs
git diff --check
```

Assignment can still report `NEEDS_PLANNING` because the delegation map intentionally has no approved UC-04 links. Automated status can say `awaiting-independent-reviews`; it neither certifies reviews nor authorizes implementation. Evaluate each current-artifact independent report with `node scripts/agents/planning-workflow.mjs evaluate-review --review <local-report.md>`. Retain source hashes/report results locally.

## Foundation validation (T001–T012)

Selected persistence adapter: `DurableStore` (`src/persistence/store.ts`) providing atomic file writes, SHA-256 checksum verification, and non-reclaimed file locking per ADR-0007.
Selected test profile: `test-controlled` operating on isolated directory sandboxes.
Exact T012 process restart validation command:

```powershell
node scripts/ci/check-runtime.mjs
node --test tests/runtime/uc04/*.test.ts
node --test tests/runtime/uc04/restart.test.ts
```

T012 drives multi-process crash and restart cycles through `tests/runtime/support/uc04/restart-child.ts` and `tests/runtime/uc04/restart.test.ts`. Across distinct OS processes, abrupt termination retains checkpoints, preserves conservative token reservations, and resumes safely from the first uncompleted step.

Actual test scope verified by `restart.test.ts`:

1. Process 1 (Initialization): Registers a scripted task with baseline workspace commit and sets up durable task storage.
2. Process 2 (Step 1): Executes step 1, consumes tokens, transitions step to done, and commits a durable checkpoint.
3. Process 3 (Step 2 Crash): Claims and reserves tokens for step 2, acknowledges its durable checkpoint, then the parent sends SIGKILL and confirms termination before settlement.
4. Process 4 (Recovery & Resume): Spawns a fresh OS process, reloads state from the retained checkpoint, conservatively settles interrupted reservations to prevent budget leakage, reruns step 2 to completion, and validates full workflow completion with accurate consumed token accounting across 4 independent OS process lifecycles.

## Shared recovery integration (T013)

Implemented shared persistence and recovery adapters in `src/persistence/adapters/`:
- `DurableApprovalStore`: Implements UC-05 `ApprovalStorePort` backed by `DurableStore`.
- `AccountingRecoveryAdapter`: Implements UC-01 durable token accounting and recovery checkpointer.
- `RepairAccountingAdapter`: Implements UC-03 repair/replan budget tracking and limits (ADR-0004).

Run integration suite:
```powershell
node --test tests/runtime/uc04/integration.test.ts
node --test tests/runtime/uc04/*.test.ts
```
`tests/runtime/uc04/integration.test.ts` (4/4 pass as of 2026-12-12) now includes real repeated-`SIGKILL` multi-process recovery composing `DurableApprovalStore` (UC-05), `DurableStatePortV02` (UC-03 admission), `reconcileAndResume` (`R09` drift refusal), and `DurableStore` budget settlement across 3 distinct OS processes (`T013`–`T014` complete). Integrated feature workflow and cross-task memory remain later `G-FEATURE`/`G-MEMORY` scope.

## Workspace UI correction

Configure `UC03_CONSOLE_OPERATOR_TOKEN` before `pnpm ui`, or supply `--token` when invoking `src/cli/workspace-ui.ts`. Enter that token in the workspace token form. All API requests require it; Host must match the bound loopback host/port and any Origin must match exactly. `/classic` permits GET/HEAD document navigation without forwarding operator authority.

Workspace UC-04 controls use the local workspace store and do not control console experiments. UC-06 review returns `503 REVIEW_ROUTE_UNCONFIGURED` until an admitted graph binding exists; the UI grants no synthetic execution authority.

The focused cached-adapter and independent-process regressions are in `concurrent-accounting.test.ts`, `uc01-adapter.test.ts` and `uc03-adapter.test.ts`. They exercise journal refresh and mutation under one lock. `scripts/eval/uc04-eval.mjs` reports controlled same-process store-reopen simulations, never process-termination or full runtime acceptance.

## Scoped correction evidence (2026-12-09)

Runtime candidate `5de9b44d` passed independent merger verification. The integrated source and freshly built emitted subsets each recorded 201 pass/2 explicit live-prerequisite skips; the merger also drove independent persisted-effect/HTTP probes and separate-process contention witnesses. Removing the API token guard in an isolated copy produced the expected HTTP 200-versus-401 assertion failure; restoring it passed. Full public exact-head CI passed on that runtime candidate. These checks close scoped T015/SPEC-C-006, while full T012–T014/T018 stay open. The paired PRs remain drafts; no merge is authorized.
