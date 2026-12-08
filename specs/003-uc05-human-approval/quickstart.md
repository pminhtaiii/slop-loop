# Quickstart and Validation Guide: UC-05

**Historical T019 checkpoint**: Subsequent `T020` (`82` real vectors) is complete locally, and `T021`–`T022` (`22` restart vectors, `C24` two-run catalogs, and `X05-GATE` handoff baseline) are implemented and reviewed while remaining open in [tasks](tasks.md) and [decisions](contracts/decisions.md) pending fresh post-repair Docker/WSL-PTY catalog runs (`full-integration.{ts,js}`; pre-repair `c97beca3` passed `104/104`, `fullAcceptance: true`), independent merger verification, exact-head public CI, and human merge (live-model quality evaluation remains separate). At that historical T019 checkpoint, T001–T019 and T023–T028 corrections were complete locally under separate phase authorizations; see [decisions](contracts/decisions.md). At integrated source `391d3ff9e484864f89cecf28133ec413b7607e86`, the full runtime gate passed typecheck, full lint, clean build and 1098 compiled tests; contributor tests passed 227/227 (exit 0). T019 source/emitted focused checks pass 2/2 each; each catalog run observes all 192 inherited approval checks in a fresh subprocess. All C01–C24 then had explicit partial local evidence; all 104 required real/restart vectors then remained not-run and unobserved effect counts remained null. Safe history keeps immutable consent separate from current assessments and observed/unknown execution. Phase 8 T019–T022 was separately authorized on 2026-10-22 (Asia/Saigon), and at that historical T019 checkpoint T020–T022 remained blocked on external owner delivery and G-PROFILE/G-REAL/G-RESTART. Planned preparation tiers are recorded separately from observed local, real, and restart tiers.

## Validate Phase 8 local baseline (historical T019 prerequisite)

For current complete UC-05 acceptance (`104/104`, `fullAcceptance: true`), run `node tests/runtime/approvals/full-integration.ts --out <report.json>` and `node dist/tests/runtime/approvals/full-integration.js --out <report.json>` with Docker running, `UC03_REAL_TIER_PROFILE` + `ANTHROPIC_API_KEY` (or offline wrapper `.agent-work/2026-12-08/uc05-final-recovery/run-without-network.mjs`), and `UC05_RESTART_LINUX_NODE` on Windows (see [decisions](contracts/decisions.md)). For the inherited Phase 8 local baseline, run `node --test tests/runtime/approvals/acceptance.test.ts`; after a clean build, run `node --test dist/tests/runtime/approvals/acceptance.test.js`. Each `acceptance.test` invocation performs two bounded fresh subprocess runs over ten explicit inherited suites, excluding itself. Reports separate `plannedPreparationLevel` from observed `localLevel` based on mapped witness suites (C02 unit, C21 mock, C23 cli). Safe metadata diagnostics include fixture/profile/oracle/source/platform/toolchain/evidence identities and named local outcomes. At that T019 baseline checkpoint, `acceptance.test` produced comparable local catalogs with `fullAcceptance: false`, 24 partial case rows and 104 required vectors marked not-run (the 82 `real` vectors were subsequently completed in `T020`; `T021`–`T022` implement the 22 `restart` vectors and `C24` comparison with `104/104` at pre-repair `c97beca3` and remain open pending post-repair Docker/Merger/CI). Missing/failed evidence, changed identities, fabricated completion/effect counters and mock-as-real promotion are rejected. Expected safe refusal or uncertainty passes only through observed inherited behavioral assertions. At integrated source `391d3ff9e484864f89cecf28133ec413b7607e86`, the full runtime gate passed typecheck, full lint, clean build and 1098 compiled tests; contributor tests passed 227/227 (exit 0). T019 source/emitted focused checks passed 2/2 each; each catalog run observes all 192 inherited approval checks in a fresh subprocess.

## Validate this planning package now

From the repository root with Node.js available:

```powershell
node scripts/agents/planning-workflow.mjs validate --dir specs/003-uc05-human-approval
node scripts/agents/planning-workflow.mjs status --dir specs/003-uc05-human-approval
node scripts/ci/check-context.mjs
```

Validation must report zero P0/P1 defects. `status` reports automated validation only (`awaiting-independent-reviews`); independent Standards and Testability reports must be evaluated separately before recording a planning quality pass. Implementation still requires [release gates](contracts/decisions.md).

## Validate Phase 3 locally

Use the approved Node.js 24/pnpm toolchain and frozen repository dependencies. If dependency setup is required, follow the existing project setup; this guide does not install or change dependencies. Use explicit test-only `uc05-local-v1` profiles and mock-marked ports. At corrected T007 integration, the focused command passed 66/66 and runtime validation passed typecheck, lint, build and 623 compiled tests:

```powershell
node --test tests/runtime/approvals/*.test.ts
pnpm run validate:runtime
```

After each later story, add its exact test files from tasks.md. After T019:

```powershell
node --test tests/runtime/approvals/control.test.ts tests/runtime/approvals/plan-binding.test.ts tests/runtime/approvals/plan-context.test.ts tests/runtime/approvals/restart-admission.test.ts tests/runtime/approvals/audit.test.ts tests/runtime/approvals/acceptance.test.ts
pnpm run validate:runtime
```

Record command and exit status, fixture/config versions and evidence scope; missing files or import errors are not behavioral RED. Existing canonical UC-03 tests remain unchanged. A runtime bootstrap pass does not establish production approval.

## Validate Phase 4 locally

Read the [Phase 4 plan](plan.md#phase-4-refinement--t008t010-planning-only), [local case obligations](contracts/acceptance.md#phase-4-local-evidence-boundary) and [authorization record](contracts/decisions.md#phase-4-implementation-authorization). The user confirmed the three seams before implementation; T008 → T009 → T010 were accepted sequentially. Task completion is recorded only in tasks.md.

With the existing approved toolchain/dependencies, run:

```powershell
node --test tests/runtime/approvals/control.test.ts tests/runtime/approvals/mock-ports.test.ts tests/runtime/approvals/cli.test.ts
node --test tests/runtime/approvals/*.test.ts
node scripts/ci/check-runtime.mjs
```

The full focused command passed 90/90 and the runtime gate passed at the source integration above. Windows SIGINT/SIGTERM observations before mutation and after commit retain the same child's last mock-store snapshots in the parent; they establish no postmortem persistence or durable runtime restart. Record actual platform/exit/signal facts and any not-run paths. Direct CLI entry remains unavailable; no production connection is added.

## Validate Phase 5 locally

Read the [authorization and three seams](contracts/decisions.md#phase-5-implementation-authorization-and-seams). T011–T013 and T025–T027 are integrated; their individual evidence is in tasks.md. Run `node --test tests/runtime/approvals/plan-binding.test.ts tests/runtime/approvals/plan-context.test.ts tests/runtime/approvals/service.test.ts`, then the complete approval suite and `node scripts/ci/check-runtime.mjs`. The integrated source/emitted approval suites pass 142/142 and the runtime gate passes 896 compiled tests, typecheck, lint and build.

The canonical consumer tests use actual service consent and mock accounting/context. Simulated new-run ledger reload does not prove process restart. Approved stale assessments are derived on reads; only pending replacement uses the existing mock assessment transaction. No real adapter/profile, durable terminal assessment or production composition is supplied.

## Validate Phase 7 locally

Read the [Phase 7 authorization and seams](contracts/decisions.md#phase-7-implementation-authorization-and-local-seams) and [history protocol](contracts/cli.md#phase-7-history-projection). At that Phase 7 checkpoint, T016–T018 was the local slice while T019–T022 then remained gated (T019–T020 are complete locally; T021–T022 are implemented/reviewed and remain open in [tasks](tasks.md) pending post-repair Docker/Merger/CI).

Run `node --test tests/runtime/approvals/audit.test.ts tests/runtime/approvals/cli.test.ts`, the complete source approval suite, then `node scripts/ci/check-runtime.mjs` and `pnpm run test:contributors`. After the clean build, `node --test dist/tests/runtime/approvals/*.test.js` checks emitted approvals.

At source `e55370fcb9ca802d97e0f87a4677836fd85cbf9d`, Source/emitted approvals passed 192/192; runtime typecheck/full lint/clean build and 1037 compiled tests passed; contributor tests passed 227/227 (exit 0). Actual subprocesses use an explicit test host, observe the same child owner state and run no repository effects. History uses complete bounded metadata pages/snapshot identity; optional owner observations and best-effort current details cannot turn approval into success. Direct executable composition stayed unavailable then. That historical Phase 7 evidence was mock/local; reconstruction from retained in-memory state was not process restart. At that historical Phase 7 checkpoint, T019–T022, production profiles/adapters, durable atomicity, real execution and actual restart remained gated and full UC-05 acceptance was then unverified (since delivered in T019–T020 and implemented in T021–T022 per [tasks](tasks.md) and [decisions](contracts/decisions.md), pending post-repair Docker/Merger/CI).

## CLI approval/rejection scenarios (after T010/T018)

Compile through the existing build. Start the trusted host operator composition with an admitted UC-04 store, context provider and operator capability. Without that configured composition the CLI must return unavailable/denied, never create a local fallback store.

Use [CLI commands](contracts/cli.md) to list a named task, show/inspect its pending request, and submit a decision with the displayed task/request versions and presentation digest. Read actual identifiers from the trusted host; do not paste invented IDs as authority.

1. **Allowed**: Request an admitted bounded read/configured command. No action prompt; verify task/control prerequisites still apply.
2. **Approval**: Propose a supported risky action. Confirm no effect and all task agents paused; show/inspect the exact safe details. Explicitly approve; observe only the interrupted action becomes eligible for guarded execution.
3. **Reject**: Reject a new pending request. Confirm all task activity stays stopped and alternate IDs/tools cannot bypass it. Provide facts only: still paused. Submit explicit revise/resume: history remains, and approval-required work gets a new request. End prevents agent continuation.
4. **Drift**: Change a bound repository/policy identity under the controlled driver. Old approval fails with a specific stale reason. Fresh approval uses a new slot; unchanged strategy does not consume a replan. Never mutate the original binding.
5. **Inspection failure**: Exceed admitted page/content bounds or supply protected payloads/terminal controls. No unsafe display or approval of hidden semantics; safe denial and pause retention.

## Real integration and restart (after external gates)

Only after G-AUTH/G-CONTRACT/G-PROFILE/G-REAL with Docker running and `UC03_REAL_TIER_PROFILE` + `ANTHROPIC_API_KEY` set (or via `.agent-work/2026-12-08/uc05-final-recovery/run-without-network.mjs`), run:

```powershell
node --test tests/runtime/approvals/integration.test.ts
$env:UC05_TEST_REAL = '1'
node --test tests/runtime/approvals/restart.test.ts
```

Note: `restart.test.ts` requires `UC05_TEST_REAL=1` (with `UC03_REAL_TIER_PROFILE` + `ANTHROPIC_API_KEY` or the no-egress wrapper) to exercise the `C15`/`C18`/`C20` claim vectors; `UC05_TEST_PTY=1` with `restart.test.ts` requires a Linux/WSL host (`process.platform === 'linux'`) for `C11` terminal signals, while Windows full runs cover `C11` PTY via `full-integration.{ts,js}` with `UC05_RESTART_LINUX_NODE`, and `C19` runs via `full-integration.{ts,js}` (`restart-c19.ts`) and `tests/runtime/integration/patch-recovery-handoff-restart.test.ts`.

The integration suite composes real UC-04 state and Tai's actual host/tool/provider admission with disposable isolated tasks. Restart suite kills/restores processes while pending/rejected, after decision save, after claim before dispatch, and after effect before settlement. Check zero blind duplicates, retained uncertainty/charges and independent unrelated tasks. Missing adapter/profile/host support is not-run with a concrete delivery owner, never simulated success. C01–C24 in [acceptance](contracts/acceptance.md) define the oracles and two-run comparison.

## Deliver evidence

Keep detailed results under ignored `docs/verification/` and managed session artifacts. Link actual owner-approved external ledgers, source/adapter/profile revisions and commands. Map every required case to its result/evidence level and disclose missing coverage. X05-GATE is ready only for the verified scope; contributor publication and human merge decisions follow their separate workflow.
