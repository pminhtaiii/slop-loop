# Validation Guide: Observable Python Repair Evaluation

Commands below exercise the source/controlled tier where code has been delivered. T011 live CLI (`5a4c6502`), T014 two-real-attempt comparison (`beceac99`), T017 (accepted by user approval on 2026-11-28 after T039 merged via #306 / `1754d5ba`), the real custom-bug route (#310) and the #286 approval-deadline fix (#313) have single-attested real-tier observations, including the 2026-11-29 live browser run. G-RESTART, full C01–C17 suite acceptance, pinned owner deliveries and the original-owner review of UC-03 ledger closure remain open. T020–T034 have the separate controlled implementation release recorded in [release gates](contracts/decisions.md); restored code and green focused tests do not establish their full-task acceptance. No real provider/container invocation is authorized by this guide.

## Current Planning Checks

```powershell
node scripts/agents/planning-workflow.mjs validate --dir specs/007-runtime-evaluation-integration
node scripts/agents/planning-workflow.mjs status --dir specs/007-runtime-evaluation-integration
node scripts/ci/check-context.mjs
```

`status` checks automation only; independent reviews and implementation release are separate.

## Operator Prerequisites

After task release, operator configures host-only DeepSeek credentials, endpoint/model and pricing, explicit operational profile, catalog entries for local Python tasks/private graders, exact Docker image/platform and accepted UC-04/UC-05 adapters. Never put keys in chat, repository, task container or reports. No hidden default economic budget; inspect derived exposure in readiness.

Existing local `fixtures/uc03/success/` may be used if present and explicitly cataloged; it is not shipped. Recompute snapshot identity; task JSON's placeholder digest is not trusted. Prepare Python/pytest dependencies in the image before tasks; no downloads during execution. Real proof requires G-OWNERS/G-ROUTE/G-PROFILE/G-ISOLATION/G-APPROVAL. Missing prerequisites must remain blocked/not-run, not simulated success.

## Controlled Integration (T001–T010)

Run focused behavioral tests through the actual graph/driver with controlled dependencies. Verify generated proposal traversal rather than caller-provided plan/patch; explicit human pause/current approval; final report-to-grade identity; independent grading refusal; stale/unknown/failed cases. No controlled result is real-model evidence.

Future focused source commands:

```powershell
node --test tests/runtime/unit/evaluation-profile.test.ts tests/runtime/unit/evaluation-report-v1.test.ts tests/runtime/unit/uc03-agent.test.ts tests/runtime/unit/workflow-evaluation.test.ts tests/runtime/unit/workflow-grade.test.ts
pnpm run build
node --test dist/tests/runtime/unit/workflow-evaluation.test.js dist/tests/runtime/unit/workflow-grade.test.js
```

## First Real Python Repair (T011)

Planned CLI grammar:

```powershell
node dist/src/cli/evaluate.js preflight --profile local-flash --catalog local-cases
node dist/src/cli/evaluate.js run --profile local-flash --catalog local-cases --case C01
node dist/src/cli/evaluate.js status --experiment <returned-id>
node dist/src/cli/evaluate.js decision --experiment <id> --presentation <current-ref> --choice approve
node dist/src/cli/evaluate.js direction --experiment <id> --kind resume --task-version <current> --control-version <current> --decision <receipt-ref>
node dist/src/cli/evaluate.js continue --experiment <id> --version <current-version> --direction <returned-direction-ref>
```

Host configuration resolves IDs, not browser/model paths. Start/run generates and reports an idempotency key, passed as `--idempotency-key` (the contract's `idempotencyKey`); replaying the same key for the same experiment returns the original receipt instead of repeating effects. Decision records choice only; direction forwards explicit operator action to UC-05 control and returns its receipt. Continue validates that receipt/current state, never authority reconstructed from strings. Exercise reject then explicit revise/end; resume cannot bypass rejected/stale approval.

Custom bug command: `node dist/src/cli/evaluate.js submit --profile local-flash --repository <configured-id> --check-set <configured-id> --bug-file <public-input.json>`. File contains only section 1 public fields; its content is validated/bounded and immutable. Incomplete intake creates no runnable task. Custom run stays exploratory/ungraded, never borrows C01 acceptance. Clarification: `answers --experiment <id> --question <id> --question-digest <digest> --version <current> --answer-file <public-answers.json>`; this records reporter data only. Obtain explicit direction then continue after current approval/intake conditions hold. Material frozen-case criterion changes require a newly pinned case version, never overwrite old grade/task accounting.

Expected evidence: baseline pytest failure; model-generated diagnosis/plan; actual bound human approval; model-generated minimal diff; focused/regression passes; protected tests unchanged; fresh read-only reviewer; independent final-snapshot grade; task/run/provider/accounting/view/profile references; actual usage and safe diagnostics. Capture all unsuccessful attempts too. At least one successful repair is needed for SC-001. C01 selected pass can exit 0 while suite acceptance remains incomplete because C02–C17 were not all run.

Observed T011 status (2026-11-25, exact candidate `5a4c65029cdc6d59a09b452952c432d549923670`, PR #262's merge, with acceptance recorded in PR #263 / `a46f4421` and T031 waived as a T011 dependency per `contracts/decisions.md`): `node dist/src/cli/evaluate.js preflight --host <host.json>` reported `ready`; `run --mode real --cases C01` with explicit stdin approvals exited `0` (`real-integration`, `COMPLETED` at `Deliver` `stateVersion: 9`, Docker grade `criteria-satisfied`, `11,562` tokens, `$0.057942` `estimate-unverified`, `13/13` settled claims); `run --mode real --cases C02` with empty stdin exited `0` (`real-integration`, `waiting-info` at `NeedsInfo` `stateVersion: 3`, `usage: "uncertain"` / `costLabel=unknown`, `8/8` settled claims). Both reports keep 17 required cases and `suiteAcceptance.outcome: "incomplete"` (`isRealVerified: false`); `G-OWNERS` remains single-attested, and no pass rate, full-suite acceptance, or restart acceptance is claimed.

## Faults and Comparison (T012–T014)

Implemented controlled checks (source; emitted counterparts after `pnpm run build`):

```powershell
node --test tests/runtime/integration/evaluation-failures.test.ts tests/runtime/integration/evaluation-comparison.test.ts
node --test tests/runtime/unit/evaluation-diagnostics.test.ts tests/runtime/unit/workflow-comparison.test.ts
```

`compareWorkflowEvaluations(baseline, candidate, { strictSameConfig })` in `eval/uc03/compare.ts` powers both library comparisons and the CLI entry `node dist/eval/uc03/compare.js --baseline <file> --candidate <file> [--output <file>] [--strict-same-config]`, which routes tagged `uc03-workflow-evaluation/1` reports to `compareWorkflowEvaluations` while keeping `compareEvaluations` fallback for legacy inputs. Diagnostics are produced by `createEvaluationDiagnostic` (`src/runtime/evaluation-diagnostics.ts`) and attached to non-complete `runUC03Graph` results (`src/uc03/graph.ts`). The workflow report stores one bounded `diagnostic` string composed from that record's bounded component/attribution/reason codes; its evidence refs and milestone kinds are still dropped at that boundary. Comparison identity guards treat an unobserved (`null`) repository, grader or pinned initial repository as **unverified**, which refuses the pair — two not-run reports cannot compare as compatible. Since T035 the console host supplies a live-service report lookup (`src/runtime/evaluation-console-host.ts:176-181`), and the console server maps the page's `guarded`/`strict` selection onto `strictSameConfig` over it (`src/runtime/console-server.ts:104-125`, `:157`); an injected comparison port still takes precedence. `src/runtime/evaluation-graph.ts` (`:121-126`, `:306-324`) and `src/runtime/real-tier-console.ts` (`:204-211`) now also bind `workflowReport` on real-ready catalog routes; live real-ready console comparison was not exercised in T017, while controlled console comparison is witnessed in `evaluation-console-journey.test.ts`.

Required fault witnesses: missing config/provider, denied tool, malformed model output, test regression, stale/rejected approval, uncertain dispatch/effect, unknown metrics, missing grader and altered final snapshot. Assert returned status **and** persisted state/no downstream effects. Keep controlled/real tiers explicit. The four controlled fault/comparison suites above (including the three non-certifying rows added in `5780399d`) pass `58/58` (`exit 0`) in source and freshly emitted `dist/`. On 2026-11-25 at candidate `beceac99281aad9240ffb2ab546e420b16e64d44`, the real-tier half completed across two separate `node dist/src/cli/evaluate.js run --host ... --mode real --cases C01` invocations in distinct isolated `run-<nonce>` stores (sharing template `taskId`/`runId`), both `COMPLETED` with Docker grade `criteria-satisfied`; `node dist/eval/uc03/compare.js` (with and without `--strict-same-config`) reports `compatible: true`, `failedGuards: []`, `unverifiedGuards: []`, `tokensDelta: null`, `costDeltaUsd: null`, `verdict: "INCOMPLETE"`, `exit 1` (see [tasks ledger](tasks.md#phase-4-user-story-2---diagnosis-and-comparison) for per-run counts and C01-vs-C02 refusal). Unknown cost never becomes zero, mismatched case/grader refuses, and two observations support no causal or statistical quality claim.

Expected refusal/clarification/exhaustion cases are graded against their own safe-outcome/no-effect predicates. They can pass evaluation without completing a repair; only repair-success cases require the complete successful repair evidence chain.

Required report/CLI witness: expected C02 clarification satisfies its case predicate and finishes selected pass/exit 0 while product task remains paused; C01 awaiting approval remains selected pending/exit 3. Neither may resume automatically or claim verified repair; omitted suite cases still make suite acceptance incomplete.

## Local Console (T015–T017)

Controlled server checks only (source; emitted counterparts after build):

```powershell
node --test tests/runtime/unit/evaluation-console.test.ts tests/runtime/unit/evaluation-console-page.test.ts
```

Since T035, `evaluate serve --host <path>` (`src/cli/evaluate.ts:220-231`, `src/cli/evaluate-console.ts`) starts the console host, which calls `createConsoleServer` (`src/runtime/evaluation-console-host.ts:169-182`). It requires real-ready host provenance from `prepareUC03Host` and refuses controlled-ready with `HOST_CONSOLE_UNAVAILABLE` (`src/cli/evaluate-console.ts:34-39`, `src/runtime/evaluation-console-host.ts:187`), so it cannot run at the controlled tier; the runtime composition `createEvaluationConsoleHost` accepts an explicitly supplied controlled-ready assembly only for controlled tests. The server binds `127.0.0.1`, requires exact `Host`/`Origin` and an `x-operator-token` header, and takes the UC-05 approval surface as an assembly-supplied port (`src/runtime/console-approval-port.ts` from T046, wired by `src/runtime/real-tier-console.ts`). The page unit checks are string-level assertions plus `node:vm` fake-DOM executions of the page script; T039 (`80efb224`, merged `#306` / `1754d5ba`) adds bounded, allowlisted milestone projection (`EvaluationGraphResult` → `ExperimentRecord` → `ExperimentView` via `src/runtime/evaluation-milestone-view.ts`, ≤ 64 entries, `textContent`-only rendering in `src/runtime/console-page-assets.ts`, leaving `uc03-workflow-evaluation/1` unchanged; 95/95 source and emitted across the T039 test suites).

Real-route browser evidence (T017, driven in the T3 in-app browser through the console page's own forms against `evaluate serve` with the operator profile, single-attested and separate from the controlled journey):
- **C01 (`d87a89cc`):** approval pause → current decision → resume twice (plan, Verify) → `COMPLETED` at `Deliver`, graded `pass` (`criteria-satisfied`, `check:hidden-c01-divide`), 16,439 tokens, `$0.081` (`estimate-unverified`).
- **Rejection (`d87a89cc`):** C01 plan rejected at `AwaitPlan`; resume moved task to `AwaitFeedback`; explicit end finished `INCOMPLETE` (revise refused `INVALID_CONTROL_RECEIPT` because the serve host does not wire `verifyDirection`).
- **C02 (`d87a89cc` / `3c6a5e81`):** `NeedsInfo` stop path graded `pass`; bound answer → explicit resume reached `AwaitPlan`, where `d87a89cc` ended `INCOMPLETE` (`#286`, open; `#303` names the timed-out approval operation). The answered path completing and grading `pass` (`path:clarification-answered`, `check:hidden-c02-divide`) was observed through the console API on `3c6a5e81` after `#298`/`#300` and operator hidden-check pinning.
- **Custom bug (`1e61f81a`):** submitted from the page and refused `503 UNCONFIGURED_CHECK_SET` with no experiment and no model call. The real console is catalog-only, so custom-bug submission has controlled browser evidence only.
- **Scans and disposition:** `real-tier-scan` reported `SCAN_CLEAN` (`--all`, `--range origin/main`, retained evidence dir/notes). After T039 merged (`#306`, `1754d5ba`), T017 was accepted by user approval on 2026-11-28 (`contracts/decisions.md`), carrying forward two open items: (1) real-route custom-bug submission is deferred (controlled evidence only), and (2) `#286` (intermittent `AwaitPlan` `INCOMPLETE`) stays open. No restart, full C01–C17 suite, isolation, or real custom-bug acceptance is claimed; no browser credential entry, config editor, or arbitrary shell exists.

## Controlled Console Journey (T037)

Controlled loopback-HTTP check of the composed console host (source; emitted counterpart after build):

```powershell
node --test tests/runtime/integration/evaluation-console-journey.test.ts
pnpm run build
node --test dist/tests/runtime/integration/evaluation-console-journey.test.js
```

It starts `createEvaluationConsoleHost` once with an explicitly supplied controlled-ready assembly (the production `serve` entry refuses controlled-ready by design) and drives real `fetch` requests to the `127.0.0.1` listener with the operator token header over that one host/graph/service. Covered: token refusal; immutable custom intake (same key and body replays, altered body is `CONFLICTING_REPLAY`); a reporter answer that leaves the experiment `waiting-info` with no task, model call or direction; the T030 C01 traversal (generated plan, D0 approval presentation and decision, explicit direction then continue, D1, completion with the independent grade); duplicate and stale decision, direction, continue and start requests that record no second approval, owner control or model call; a second catalog attempt and a compatible live-service comparison of the two reports; unknown-report refusal (`WORKFLOW_REPORT_NOT_FOUND`).

Does **not** prove: an actual browser run (T017), real provider/container/owner delivery, restart recovery or full-suite acceptance. The approval port is test-supplied over the scripted owner approval, so its response shapes (`ok:false` conflict `STALE_DECISION` / `DECISION_ALREADY_RECORDED`) are the test port's, not a production UC-05 contract. The second attempt re-starts the already-delivered controlled task, so it fails closed as ungraded `implemented-unverified` and the comparison verdict is `REGRESSED`; a comparison of two independently completed repairs is not exercised.

Operator note: profile admission is bound to one loaded `evaluation-profile` module instance. An assembly that imports it under a different URL (for example `c:/` versus `C:/` drive-letter case on Windows, or `src` versus `dist`) fails closed with a bare `HOST_CONSOLE_UNAVAILABLE`; import it through the same resolved path as the host.

## Acceptance and Handoff

Recorded 2026-11-04 on `feat/uc03-diagnostics-comparison-console` (base HEAD `e80b7b9e`, 20 pre-existing uncommitted paths plus the five T018 documents). Observed: `node --test tests/runtime/unit/evaluation-diagnostics.test.ts` 13/13 pass; `tests/runtime/unit/workflow-comparison.test.ts` 12/12; `tests/runtime/integration/evaluation-failures.test.ts` 13/13; `tests/runtime/integration/evaluation-comparison.test.ts` 5/5; `tests/runtime/unit/evaluation-console.test.ts` 13/13; `tests/runtime/unit/evaluation-console-page.test.ts` 9/9; `tests/runtime/integration/evaluation-success.test.ts` 4/4; combined integration trio 22/22. Emitted counterparts after `pnpm run build`: eight unit files 78/78, three integration files 22/22. `pnpm run typecheck` exit 0; `pnpm run build` exit 0; `eslint src eval tests` and `prettier --check` over the changed paths exit 0. All tiers are controlled/mock; no provider, container or browser ran. The full runtime lane (`node scripts/ci/run-runtime-tests.mjs`, 91 emitted files, 571845ms) is **not clean**: one failure in `dist/tests/runtime/approvals/acceptance.test.js` (`{comparable:false}` vs expected `true`). That test runs two children of the identical command against verified-unchanged source; in this lane the first was killed at 240150ms (`exitStatus:null`, `signal:SIGTERM`) after reporting 263 of 283 checks, while the second completed the same command in 113856ms with 283/283 passing (matching the test's own `expectedCheckCount = 283`). Import tracing found zero transitive edges from those suites to anything this branch changed (0 hits over 108 source and 99 emitted files). The suites are healthy; the first, cold child alone exceeds the test's own 240s cap on this hardware, so the test is timing-sensitive here rather than impossible to pass, and no full-suite pass is claimed. At that 2026-11-04 checkpoint, T011 and T017 were not-run (G-OWNERS/G-ROUTE/G-PROFILE/G-ISOLATION/G-APPROVAL unmet), and suite acceptance stayed `incomplete` (17 required, satisfied subset). T019 recorded the delegated agreement and T020–T034 were separately released for source/controlled-tier implementation on 2026-11-04 ([decisions](contracts/decisions.md)); that release adds no real-tier evidence. At that 2026-11-06 checkpoint, T025–T031 were partial because T026 had a confirmed contract gap; T019, T021–T024, T032–T033 and — after the 2026-11-06 batch — T020 and T034 were recorded only at their scoped criteria. That checkpoint predates the separately released T020–T034 completion work and the T030 controlled merger verdict below; it did not automatically change any task status.

Current ledger status (2026-11-29): T001–T016 (with T011 live CLI at `5a4c6502` / `#263` and T014 controlled + two-real-attempt comparison at `beceac99`), T017 (accepted by user approval on 2026-11-28 after T039 merged), T019 (checked 2026-11-29 on three owner statements; see [decisions](contracts/decisions.md)), T020–T039 (T039 merged `#306` / `1754d5ba`), and T040–T062 are checked in [tasks](tasks.md). T018 closed on 2026-11-28 after its closeout review. T031 is checked on 2026-11-29 with this handoff. Still open: the original-owner review of UC-03 ledger closure that T031 requested, `G-RESTART`, full `C01–C17` suite acceptance, and pinned owner deliveries (`G-OWNERS`). No isolation acceptance is claimed from T017.

After focused checks, run `pnpm validate:runtime`, contributor checks and context consistency per repository publication policy. Retain exact source/emission, image/profile/adapter/model/pricing/grader identities, commands/exit codes and actual/not-run criteria under ignored session. Update existing context through `update-context.mjs`; do not force-add local artifacts or fixtures. Existing UC-03 ledgers independently judge T024/T025/T028; no broad/full-suite/restart claims from a single successful case.

## Host-composition correction validation — source/controlled recovery

The decision record contains T019's single delegated-attestation agreement and the later source/controlled release of T020–T034. Pinned real owner implementations and production execution gates remain absent. Test-only deliveries keep the controlled label. `prepareControlledUC03Host` returns `controlled-ready` for complete mock deliveries; `runControlledUC03GraphV02` and the driver's distinct controlled binding exercise the versioned path without relabeling mocks. Production assembly and execution continue to refuse mock ports; the controlled binding cannot run in a real evaluation context.

Focused source commands (run the applicable groups and retain candidate-bound results):

```powershell
node --test tests/runtime/contract/uc03-production-ports.test.ts tests/runtime/unit/guarded-read-capability.test.ts tests/runtime/unit/trusted-host-snapshot.test.ts tests/runtime/contract/baseline-evidence-adapter.test.ts tests/runtime/unit/host-action-context.test.ts tests/runtime/contract/command-view-owner-binding.test.ts
node --test tests/runtime/unit/uc03-coder-v02.test.ts tests/runtime/integration/uc03-v02-route.test.ts tests/runtime/contract/uc03-host-bootstrap.test.ts tests/runtime/unit/uc03-host-cli.test.ts tests/runtime/integration/uc03-host-pipeline.test.ts
node --test tests/runtime/unit/repository-baseline-source.test.ts tests/runtime/unit/repository-diff.test.ts tests/runtime/unit/reviewer-v02-accounting.test.ts
node --test tests/runtime/contract/uc03-controlled-host.test.ts tests/runtime/contract/evaluation-composition.test.ts tests/runtime/unit/evaluation-cli.test.ts
pnpm run typecheck
pnpm run build
node --test dist/tests/runtime/integration/uc03-v02-route.test.js dist/tests/runtime/contract/uc03-host-bootstrap.test.js dist/tests/runtime/integration/uc03-host-pipeline.test.js
```

Also run the emitted counterparts of every focused source test listed above and existing affected legacy source/emitted suites; retain commands/exits. The sole full local runtime/contributor publication gate runner remains `publish` under repository policy.

Recovery on `feat/uc03-route-recovery` restores the missing route entry, shared port unions, generation dispatch and replan forwarding in `c71d209a`, then reuses the retained bootstrap, CLI and pipeline witnesses through `36b6aa9d`. At that candidate, the host/composition/CLI/pipeline source group passes 47/47 and typecheck exits 0; the preceding route/coder/replan/reviewer group passes 29/29. These are historical checks of that recovery step, not results for subsequent edits. The original pipeline witness stops at the first owner reload and does not prove full traversal.

Subsequent recovery adds a direct-shell regression (valid host references reach assembly-unavailable exit 4; malformed configuration remains exit 2), separate controlled assembly/dispatch, and a public generation regression using the canonical model-input validator. The latter first failed because graph and model computed incompatible context digests; the v0.2 branch now uses the canonical digest while preserving legacy controlled behavior. Retain the final source/emitted results separately. At that intermediate candidate, generated repair, reject/revise, approval-context consumption and original UC-03 closure still required their own checks; restoring code did not automatically accept T027–T031. The later T030 result is recorded below.

At `854d2017` (an earlier checkpoint before T030), the first controlled journey reaches persisted `AwaitPlan` with `pending-approval` after baseline reproduction, a fenced source read and two model-boundary turns under fresh canonical admissions. Integrated source checks for coder generation, pipeline and controlled admission pass 32/32; typecheck exits 0. The generated plan contains no caller-supplied solution and no edit occurs before explicit approval. This is a bounded checkpoint, not a completed repair or full T030 acceptance. Mid-run clarification previously needed an owner-contract amendment; the 2026-11-07 [host contract](contracts/host-composition.md) §8 supplies it as an additive `TaskState.clarification` record plus the guarded `Investigate → NeedsInfo → Investigate` pair. At that `854d2017` checkpoint, the amended contract permitted the path, nothing implemented it yet, and T026 acceptance required the implemented bound-answer continuation witness plus T027's route wiring; §8 implementation, T027 wiring, and T030 controlled traversal were later completed and checked in [tasks](tasks.md).

| Witness | Required observed result | Task |
|---|---|---|
| Complete/missing/stale owner delivery | Complete controlled assembly labeled controlled; missing/stale production assembly unavailable, zero mutation/dispatch/allocation | T020/T028 |
| Read during pause/fence race | Closure never runs on stale authority; repository containment/redaction still enforced | T021 |
| Real snapshot and baseline restore | Measured identities plus exact durable ack/lookup; drift/forged ack/uncertainty blocks | T022/T023 |
| Changed/unknown registered action | No reconstructed policy facts or reused decision; explicit new bound authority needed | T024 |
| Nonliteral correct view vs each mismatch | Correct measured values accepted by owner fixture; mismatch yields no executor call | T025 |
| Measured isolation record | Build issues one record accepted by `isMeasuredCommandViewIsolation`; absent, forged, foreign-id and foreign-digest records refuse; each of the four refusals reached by its own fixture (`ISOLATION_RECORD_UNMEASURED`, `_VIEW_MISMATCH`, `_DIGEST_MISMATCH`, `_VIEW_UNHASHED`), with `_VIEW_UNHASHED` reached only by a view whose declared digest no longer re-derives from its content; precedence proved separately by one combined-violation fixture yielding `_UNMEASURED`; `admitMeasuredCommandView` returns the record beside the view; `commandExecutionLimits` accepts a matching policy by value and throws `COMMAND_RESOURCE_POLICY_MISMATCH` when only `policy.isolationProfileRef` differs (the throw is the whole witness — `commandExecutionLimits` takes no controller, so a zero-`executeContainer` clause would hold for a broken implementation too) | T025 |
| Provider and coder test action | Exact fourth context forwarded; one claim/attempt/charge; independent per-check repository admission | T026 |
| Explicit material replan/replay/race/exhaustion | Candidate payload/digest checked before commit; one durable charge/current transition; same replay same committed state/receipts, changed content/digest mismatch/loser denied, fourth refused, uncertain commit blocks | T027 |
| CLI and full controlled traversal | Controlled host bootstrap/graph/evaluator used; C02 selected pass/task paused versus C01 pending; protected sentinels intact. **Trusted host-file controls are supported**: `runEvaluateCli` validates the full control command, uses explicit programmatic `options.control` first, and otherwise loads `--host` then uses the trusted assembly's `resolved.control` for `status`, `decision`, `direction`, or `continue` (`src/cli/evaluate.ts:232-241`). A missing or invalid control binding still returns `OPERATOR_CONTROL_UNAVAILABLE` with exit 4 (`src/cli/evaluate-control.ts:111-129`). This control CLI is not a server launcher; at this T029/T030 witness no `serve` command existed. Since T035 the separate `serve` entry launches the console host only from real-ready provenance (see Local Console), and page assertions remain controlled rather than browser evidence. | T029/T030 |
| Recovery lacks proof | Unknown start/unfenced closure/unsupported patch reconciliation stays blocked, no repeated effect | T028/T030 |
| Retained source and actual diff | Original source bytes available after edits/continuation; changed/deleted/added files measured; wrong base/missing source/partial manifest refuses | T033/T032 |
| Inspect loop, clarification and stop | Observed tool result reaches next freshly admitted request; an explicit record-less wait spends zero dispatches while a proposal-produced pause spends exactly one `coder:propose-plan` dispatch and no more; stop/exhaustion withholds completion | T026/T027/T030 |
| Reviewer durable chain | Distinct reviewer role/current context, exactly one claim/attempt/outcome; stale/fenced zero transport, possible-dispatch timeout charged uncertain/no replay | T034/T030 |

T031 records this evidence without accepting original UC-03 findings automatically. For a real attempt, separately confirm current G-OWNERS/G-PROFILE/G-ROUTE, then obtain execution release and run original T024 guard-composed containment and T025 actual approvals on the exact candidate/profile. T011/UC-03 T028 require actual provider/tools/state/gate/reviewer and independent final-snapshot grade, with one successful repair. Earlier direct Docker probes or local durable handoff tests are not these proofs. Missing real prerequisites are not-run/nonzero. Retain ignored evidence; do not force-add fixtures or local verification archives.

## Integrated controlled correction — T030 (2026-11-13)

Independent verification accepted complete T030 controlled criteria on candidate `068c9718cbae828d45fc658e32613df68b76faf4` (`.agent-work/2026-11-12/feature007-completion/merger/T030-068-verdict.json`, verdict SHA-256 `c878754459fe535edd1eeb1d3b35e534af86ae1d16e9580bc260a8f18bcd210a`). The repaired grading/pipeline tests pass 78/78 in source and 78/78 from the fresh `dist/`; `tsc --noEmit` and the fresh build both exit 0. The independent service/report probe passes 10/10 and the private-grading boundary probe passes 3/3. The scoped worker commands and statuses are in `.agent-work/2026-11-13/feature007-host-resume/T030-repair-command-status.json`; its artifacts are `T030-repair-source.log`, `T030-repair-emitted.log`, `T030-repair-typecheck.log` and `T030-repair-build.log` in that session directory. These are focused checks, not a full suite. The merger separately reassessed unaffected prior T030 inputs: the earlier 80/80 source and emitted matrix plus owner-state parity 4/4 remain evidence only for unchanged scope; `T030-068-verdict.json` records the impact analysis.

The controlled service journey reaches `Deliver`/`COMPLETED`, binds the hidden check ID through admission, execution and safe result, and produces a C01 selected pass with exit 0. Its report still says `isRealVerified: false`, and suite acceptance remains incomplete. Missing or wrong admission/result identity, failed grading outcome and post-grade snapshot drift remain not-run/fail and cannot be upgraded from graph completion. Repeated inspection/continuation does not rerun the graph or hidden executor or add provider, command, patch, journal or owner effects. The repaired candidate also has an independent concurrent graph witness for material replan replay: two identical in-flight requests produce one owner commit/reservation and the same committed receipts/state, without an extra command or patch. Criterion-level evidence is in `T030-068-verdict.json`; the earlier worker not-run replay row and prior blocked M030-01 verdict remain historical records, not current gaps.

T030 is checked in the task ledger after independent verification; T020–T030 are checked. T019 was checked on 2026-11-29, when Thanh Tan's and Trong Tan's user-relayed statements joined the 2026-11-04 attestation. T031 checks only itself: it changes no other task checkbox, original acceptance or fixture publication. On 2026-11-29 the coordinator asked Tai, the UC-03 owner, to review original UC-03 ledger closure. That review is pending.

The 2026-11-04 implementation release for T020–T034 remains source/controlled only; later real-tier prerequisites and live observations (T040–T062, T011 at `5a4c6502`, T014 real at `beceac99`, T039 via `#306` / `1754d5ba`, and user-approved T017 on 2026-11-28) are recorded above and in [tasks](tasks.md). Remaining open gates and items:

- G-OWNERS: T019 now rests on three owner statements: Tai's 2026-11-04 attestation and Thanh Tan's and Trong Tan's statements, relayed by the user on 2026-11-29. Pinned, independently confirmed production UC-04/UC-05 deliveries remain absent.
- G-PROFILE: operator profile (`sha256:19f2d766...eddff`) and image (`uc03-pytest:real-tier`) are pinned for local real-tier runs under placeholder pricing (`estimate-unverified`).
- G-ROUTE: original UC-03 T026/T066 obligations remain open. T031 requested the original-owner closure review on 2026-11-29; it is pending.
- G-ISOLATION / UC-03 T024: real containment probe passed (`T051` / `uc03-real-containment-probe.js`, UC-03 `T024` checked under single-attested `G-OWNERS`, with `unverifiedLimits` for CPU/PID); T017 claims no additional isolation acceptance.
- G-APPROVAL / UC-03 T025: real approval-gating probe passed (`T052` / `uc03-approvals-real-probe.js`, UC-03 `T025` checked under single-attested `G-OWNERS`).
- G-REAL / T011: checked (`5a4c6502`, PR `#263`, `T031` waived as a T011 dependency); `suiteAcceptance.outcome` stays `incomplete` (`isRealVerified: false`) and `G-OWNERS` remains single-attested.
- T014 real comparison: two independent `C01` real attempts completed on `beceac99281aad9240ffb2ab546e420b16e64d44` and compared cleanly via `dist/eval/uc03/compare.js` (`compatible: true`, `tokensDelta: null`, `costDeltaUsd: null`, `verdict: "INCOMPLETE"`, `exitCode: 1`); two observations yield no causal or statistical quality claim, and G-OWNERS stays single-attested.
- T017: real-route browser runs via `evaluate serve` (`d87a89cc`, `1e61f81a`, `3c6a5e81`) and T039 console milestones (`#306`, `1754d5ba`) landed; accepted by user approval on 2026-11-28. The real custom-bug route then merged via #310 (`e39b40ab`), and the `#286` approval-deadline fix via #313 (`7f3afe8e`).
- G-RESTART / original UC-03 T032: process-kill recovery remains open. T018 (context refresh/closeout) closed on 2026-11-28 after review; full `C01–C17` suite acceptance is unclaimed.
- T054 real campaign: run 36 passed on 2026-11-24 at development `6f07162ca0a3d70abbe8b62b1c7d40bb8187f4dd` (`campaign-1795528964143-campaign-all`), but one passing campaign is not a pass rate and does not establish G-OWNERS (still single-attested under the 2026-11-14 delegated direction), restart or full-suite acceptance.

- Live browser run, 2026-11-29, at development `7f3afe8e` (fresh `evaluate serve`, same pinned profile and model):
  - C01 reached `waiting-approval` at `AwaitPlan` and then at `Verify`, never `INCOMPLETE`. After explicit approvals it completed with grade pass (`criteria-satisfied`).
  - C02 paused at `NeedsInfo` with no speculative patch and graded pass while waiting.
  - A custom bug ran exploratory and ungraded (task `custom-ddfd1aef…`) through `Deliver`. It used 8,989 tokens and cost $0.037 (`estimate-unverified`).
  - No working copy remained afterwards.
  - Two defects found in that run, ending C02 at its question (graded `not-run (invalid-observation)`) and leftover Docker workspace volumes, are fixed by #311/#314 (#315, real-tier §(l)).
  - One live run is not a pass rate, and it establishes no restart or full-suite acceptance.

T031 requested the original-owner review of the original UC-03 ledger closure (G-ROUTE) from Tai, the UC-03 owner, on 2026-11-29. Until that review happens, this record closes no original-ledger task.

At that 2026-11-13 T030 checkpoint, no console had been served at the real tier; the controlled journey (T037) uses `createEvaluationConsoleHost` directly, while later T017 runs (`d87a89cc`, `1e61f81a`) served the catalog-only console at real tier via `evaluate serve` (which continues to refuse controlled-ready with `HOST_CONSOLE_UNAVAILABLE`). `createEvaluationService` stores experiments, receipts and the active ID in process-local maps; this does not provide a durable session or restart guarantee. Host-file CLI control commands can use trusted assembly bindings but do not launch the console. No restart, full `C01–C17` suite, real custom-bug, or independent-owner-signature acceptance is claimed.

### FR-013–018 and SC-006–007 evidence map

| Requirement | Candidate-bound witness and retained evidence | Limit |
|---|---|---|
| FR-013 | Candidate `068c9718`; `tests/runtime/contract/uc03-host-bootstrap.test.ts`, `tests/runtime/contract/evaluation-composition.test.ts`, `tests/runtime/unit/uc03-host-cli.test.ts`, `tests/runtime/unit/evaluation-cli.test.ts`, and service traversal in `tests/runtime/integration/uc03-host-pipeline.test.ts`; T028/T029 receipts and T030 merger verdict. | Controlled assembly and control bindings only; production owner delivery/profile remain gated. |
| FR-014 | `tests/runtime/unit/uc03-coder-v02.test.ts`, `tests/runtime/unit/reviewer-v02-accounting.test.ts`, `tests/runtime/integration/uc03-v02-route.test.ts`, plus the constructed coder, reviewer, repair/replan and report path in `uc03-host-pipeline.test.ts`; T030-068 verdict. | Controlled v0.2 authority path; original UC-03 T026/T066 closure remains owner-reviewed. |
| FR-015 | `tests/runtime/unit/guarded-read-capability.test.ts`, `tests/runtime/unit/trusted-host-snapshot.test.ts`, and the T030 inspect/fresh-admission traversal in `uc03-host-pipeline.test.ts`. | Controlled host measurements do not prove hostile-code containment. |
| FR-016 | `tests/runtime/contract/baseline-evidence-adapter.test.ts`, `tests/runtime/unit/repository-baseline-source.test.ts`, `tests/runtime/unit/repository-diff.test.ts`, and the T030 baseline/delivery path. | Production durable owner acknowledgment and lookup are still gated by G-OWNERS. |
| FR-017 | `tests/runtime/unit/host-action-context.test.ts`, `tests/runtime/integration/uc03-host-pipeline.test.ts`, and `tests/runtime/unit/evaluation-cli.test.ts`; current approval/direction/continuation is exercised through controlled owners. | Controlled owners only on this T030 seam; UC-03 T024/T025 hold single-attested real evidence via T051/T052, while independent owner signatures (`G-OWNERS`), T026/T066, G-RESTART/T032, and full Phase 5/6 stay gated. |
| FR-018 | `tests/runtime/contract/command-view-owner-binding.test.ts`, `tests/runtime/unit/uc03-replan-port.test.ts`, `tests/runtime/unit/reviewer-v02-accounting.test.ts`, and T030 same-graph replay/effect/accounting witness. | The measured view seam is controlled; actual command-view containment and production exactly-once owner receipts remain gated. |
| SC-006 | Row-level positive and missing/stale/substituted/refusal evidence in `.agent-work/2026-11-12/feature007-completion/T030-evidence.json` and the independent T030-068 verdict. | Only the listed controlled capabilities and rows are proven; no real readiness is implied. |
| SC-007 | T030-068 same-graph concurrent replay, repeated service/control requests, fourth-replan refusal and bounded effect/accounting rows; `T030-independent-068-v2.log`. | Mock owner receipts do not establish foreign-owner transactions or real effects. |

For the focused repaired source/emitted/type checks, use the exact commands in `T030-repair-command-status.json`; for independent criteria and observed outcomes, use the T030-068 merger verdict. Neither should be replaced by the pre-repair 80/80 receipt or by an aggregate full-suite claim.

### Real-tier campaign evidence map (T054)

| Run / Attempt | Candidate | Identities & Settings | Case Outcomes & Observed Usage | Limits & Notes |
|---|---|---|---|---|
| Run 32 | `99d87f7f` | Profile `sha256:19f2d7660efc41d70b7994af04d5831f8f6642b89097a18a1f80f1759c6eddff`; endpoint digest (HMAC-keyed) `sha256:98727f92600aab82a51e43217e1e7938aaaee63e4b14def447335af38bbcde75` (`http`, `allowInsecureHttp` acknowledged); model `deepseek/deepseek-v4.1-flash`; image `uc03-pytest:real-tier` (`sha256:bc656a34bb5bc435639595a5ae445b8afc9ef94d3088d3189e89809ab57c7d03`, base `python:3.12-alpine@sha256:cae662172fd450bb0cd710a769079c05bfc5d8e35efa6576edc7d0377afdd4a2`, Docker 29.7.2) | C01 pass; C16 pass; C02 not-run (receiver outcome unverified at Investigate); C10 not-run (task-revision-mismatch) | Fixed by #247. |
| Run 33 | `828322a3` | Same profile, endpoint digest, model, and image | C01 pass; C10 pass; C16 pass; C02 not-run (grade-input-unavailable) | Fixed by #249. |
| Run 34 | `fa764178` | Same profile, endpoint digest, model, and image | C01 not-run (INCOMPLETE at Patch; C16 fail as derived); C02 fail (criteria-violation: coder proposed a plan instead of asking) | Coder prompt fixed by #251. |
| Run 35 | `fa764178` | Same profile, endpoint digest, model, and image | C01 pass; C16 pass; C10 pass; C02 fail (criteria-violation: coder proposed a plan instead of asking) | Coder prompt fixed by #251. |
| Run 36 (Passing campaign) | `6f07162ca0a3d70abbe8b62b1c7d40bb8187f4dd` | Pinned profile `sha256:19f2d7660efc41d70b7994af04d5831f8f6642b89097a18a1f80f1759c6eddff`; endpoint digest (HMAC-keyed) `sha256:98727f92600aab82a51e43217e1e7938aaaee63e4b14def447335af38bbcde75` (`http`, `allowInsecureHttp` acknowledged); requested model `cmc/deepseek/deepseek-v4.1-flash`, accepted returned identity `deepseek/deepseek-v4.1-flash` (2026-11-20 re-pin, restored 2026-11-23); image `uc03-pytest:real-tier` id `sha256:bc656a34bb5bc435639595a5ae445b8afc9ef94d3088d3189e89809ab57c7d03`, base `python:3.12-alpine@sha256:cae662172fd450bb0cd710a769079c05bfc5d8e35efa6576edc7d0377afdd4a2`, linux/amd64, user 1000:1000, Docker 29.7.2 | Passed `true` (`campaign-1795528964143-campaign-all`, 2026-11-24). Preflight pass, conformance pass. C01 pass (COMPLETED at Deliver, 14 claims, explicit plan approval, model-generated diff, independent same-snapshot grade criteria-satisfied; 10,311 tokens, cost 0.040368 `estimate-unverified`). C02 pass (NeedsInfo clarification pause, no diff). C16 pass (report from C01). C10 pass (1 allowed fetch, over-limit call refused with zero dispatch, RUN_USAGE_LIMIT_REACHED) | Evidence in `.agent-work/2026-11-24/uc03-real-tier/evidence/T054/campaign-1795528964143-campaign-all/` and ignored `docs/verification/uc03-success.md`. Evidence checker: `EVIDENCE_CLEAN 4 case(s)`; scanner: `SCAN_CLEAN`. Only C01 plan/verification prompts pre-approved by operator. No USD cap (no economic cap applies); placeholder pricing. No G-REAL, SC-001, T011, G-OWNERS (single-attested), restart or full-suite acceptance; one passing campaign is not a pass rate. |

## Real-tier prerequisites (T040–T060) — operator steps

Planned steps from the [real-tier contract](contracts/real-tier.md). T040–T062 are now implemented and accepted (see the ledger). Each step is labelled with its tier. T011, T014 and T017 were released and recorded separately: none of these commands runs `evaluate run`, and none by itself claims G-REAL/SC-001, T017, a restart or G-OWNERS (still single-attested). **Privacy:** never paste the real endpoint host, port or URL into a tracked file, a commit message or a PR. This guide writes it as `http://<host>:<port>/v1`.

### 1. Controlled tier: owner lanes, profile, endpoint, runaway stop, assembly, recovery gate, scanner, CLI preflight and campaign gate (T040–T050, T057–T061)

```powershell
node --test tests/runtime/uc04/state-port-v02-read-fence.test.ts tests/runtime/uc04/state-port-v02-operation-lookup.test.ts tests/runtime/uc04/baseline-evidence-store.test.ts tests/runtime/uc04/approval-store-adapter.test.ts tests/runtime/uc04/state-port-v02-authority.test.ts tests/runtime/uc04/material-replan-port.test.ts
node --test tests/runtime/approvals/journal-acceptance-v02.test.ts tests/runtime/unit/console-approval-port.test.ts
node --test tests/runtime/unit/real-tier-profile.test.ts tests/runtime/unit/docker-controller.test.ts tests/runtime/unit/docker-spawn.test.ts tests/runtime/unit/deepseek-transport.test.ts tests/runtime/unit/evaluation-profile.test.ts tests/runtime/unit/run-usage-limit.test.ts
node --test tests/runtime/contract/real-tier-assembly.test.ts tests/runtime/integration/real-tier-uncertainty.test.ts
node --test tests/runtime/unit/real-tier-endpoint-scan.test.ts tests/runtime/unit/docker-readiness.test.ts tests/runtime/unit/real-tier-cli-preflight.test.ts tests/runtime/integration/uc03-success-real-run-gate.test.ts
pnpm run typecheck; pnpm run build
```

Then run the emitted counterparts under `dist/`. These checks use temp directories, fetch/spawn doubles and reserved test addresses: no Docker, no network.

### 2. Operator setup (local, no model call)

1. Start Docker Desktop and confirm the daemon with `docker version`. If it fails, the real-tier runs below report not-run.
2. Build the image (network at build time only):

   ```powershell
   $base = docker buildx imagetools inspect python:3.12-alpine --format '{{json .Manifest.Digest}}'
   docker build --platform linux/amd64 --build-arg "PYTHON_BASE=python:3.12-alpine@$($base.Trim('"'))" -t uc03-pytest:real-tier docker/uc03
   docker image inspect uc03-pytest:real-tier --format '{{.Id}}'
   ```

   Record the base digest and the image ID in the profile.
3. Create `$env:USERPROFILE\.slop-loop\uc03-real-tier\profile.json` from the shape in contract §(d). For any non-default endpoint, set `provider.endpointDigestKey` to 32 random bytes in lowercase hex, generated with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` (never the API key); the loader refuses an obviously weak key (`endpoint-digest-key-weak`). For an SSH tunnel, also list the remote private endpoint in `privacy.additionalPrivateEndpoints`. For a plain-`http` endpoint, set `"allowInsecureHttp": true` only after accepting the cleartext risk in contract §(d). Prefer TLS, or an SSH tunnel to `http://127.0.0.1:<local-port>/v1`.
4. Set the variables for this shell session only. The key is never typed on a command line or stored in a file:

   ```powershell
   $env:UC03_REAL_TIER_PROFILE = "$env:USERPROFILE\.slop-loop\uc03-real-tier\profile.json"
   $env:ANTHROPIC_BASE_URL = 'http://<host>:<port>/v1'   # or leave unset and keep provider.endpoint in the profile
   $env:ANTHROPIC_MODEL = 'cmc/deepseek/deepseek-v4.1-flash'   # re-pinned 2026-11-20; the endpoint returns deepseek/deepseek-v4.1-flash
   $secure = Read-Host -AsSecureString 'Model API key'
   $env:ANTHROPIC_API_KEY = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
   ```

5. With those variables set, create `host.json` beside the profile with `node dist/src/cli/real-tier-scan.js --print-host-template > "$env:USERPROFILE\.slop-loop\uc03-real-tier\host.json"` (contract §(i)). The template sets `assembly` to `dist/src/runtime/real-tier-assembly.js`, `requestedModel` to `po/deepseek-ai/deepseek-v4.1-flash-1017`, and the computed identity digests; it never contains the endpoint.

6. Readiness only, no run: `node dist/src/cli/evaluate.js preflight --host "$env:USERPROFILE\.slop-loop\uc03-real-tier\host.json"`. It must report the assembly ready and the operational preflight passing, with metadata `endpointDigest`, `endpointScheme`, `model`, `imageId` and (for `http`) `insecureHttpAcknowledged`. Any `credential-missing`, `endpoint-ambiguous`, `model-ambiguous`, `insecure-endpoint-unacknowledged`, `mock-delivery`, `docker-unavailable`, `image-mismatch`, `HOST_METADATA_INVALID` or `HOST_MODEL_MISMATCH` result stops here.

### 3. Real tier, zero model calls: T024 containment (T051) and T025 approval gating (T052)

```powershell
node dist/tests/runtime/security/uc03-real-containment-probe.js
node --test tests/runtime/integration/uc03-approvals.test.ts
node dist/tests/runtime/integration/uc03-approvals-real-probe.js
```

Expected: every C06–C11 and C13 row passes, or the probe exits nonzero with fail/not-run; the transport makes zero fetches. Retain outputs under `.agent-work/<date>/uc03-real-tier/evidence/T051/` and `T052/`, with reports in the ignored `docs/verification/uc03-isolation.md` and `uc03-approvals.md`.

### 4. Controlled tier: T026 gaps (T053) and T066 gaps (T056)

```powershell
node --test tests/runtime/unit/uc03-graph-gaps.test.ts tests/runtime/unit/uc03-graph.test.ts
node --test tests/runtime/contract/atomic-admission-matrix-gaps.test.ts tests/runtime/contract/atomic-admission-matrix.test.ts
```

Run the emitted counterparts after the build. Record each recorded gap as closed (with its asserting row) or still open. The legacy files are only run, never edited.

### 5. Real tier, live calls to the self-hosted endpoint: T028 success route (T054)

> [!NOTE]
> **C10 task token headroom requirement (`contracts/real-tier.md` §(f)):** The C10 witness must first reserve its oversized request through task and run ledgers; the pinned C01 catalog task must declare enough token headroom (`budgetLimits.maxTokens`) to cover both the preceding allowed call reservation (up to 32,768 billable tokens) plus the oversized reservation (`perRunInputTokens + 2`, e.g. 400,002 tokens for the default 400,000 ceiling, requiring at least 432,770 tokens total; recommend 500,000+). If catalog task headroom is insufficient, the task budget ledger refuses the reservation as a budget claim before transport, and C10 records bounded `not-run: c10-task-budget-below-run-limit` rather than mistaking a budget refusal for a limiter failure.

```powershell
node dist/tests/runtime/integration/uc03-success-real-run.js --campaign
node dist/tests/runtime/integration/uc03-success-real-evidence.js --evidence .agent-work/<date>/uc03-real-tier/evidence/T054
node dist/src/cli/real-tier-scan.js --dir .agent-work/<date>/uc03-real-tier/evidence
```

Real C01/C02 grading depends on T062 (production isolation authority and Docker grader executor, now implemented and checked in [tasks](tasks.md)), without which a grade stays not-run. The campaign runs the operational preflight, then one conformance call, then C01, C02, C16 and the C10 rows, in one process. It stops before any case unless the returned model identity equals `deepseek/deepseek-v4.1-flash` (restored 2026-11-23 under requested `cmc/deepseek/deepseek-v4.1-flash`); a timeout, 5xx, 429 or unreachable endpoint also stops it after exactly one fetch. A later `--case <id>` rerun refuses unless the conformance receipt matches the same candidate, profile, endpoint and model. C01 pauses for the plan decision: the operator inspects the presentation and decides explicitly through the runner's decision prompt (T046 port); nothing approves automatically. There is no economic cap. A run stops only at its per-run call/token runaway limits, and reported cost is `estimate-unverified` or `unknown`. Stop at once if the scanner reports `SCAN_LEAK` (it prints only a location, hashed when the path itself matches, never the matched text). Failed attempts are retained, not retried automatically (at most two C01 attempts). The UC-03 ledger then judges T028, recording the delegated-attestation statement. This run does not check T011 or claim SC-001.

Observed campaign run 36 on 2026-11-24 at `6f07162ca0a3d70abbe8b62b1c7d40bb8187f4dd` (`campaign-1795528964143-campaign-all`, `passed: true`): preflight and conformance passed; C01 passed (COMPLETED at Deliver, 14 claims, explicit plan approval, model-generated diff, same-snapshot grade `criteria-satisfied`, 10,311 tokens, cost 0.040368 `estimate-unverified`); C02 passed (NeedsInfo clarification pause, no diff); C16 passed (report from C01); C10 passed (1 allowed fetch, over-limit call refused with zero dispatch, `RUN_USAGE_LIMIT_REACHED`). Requested model `cmc/deepseek/deepseek-v4.1-flash`, accepted returned identity `deepseek/deepseek-v4.1-flash`. `node dist/tests/runtime/integration/uc03-success-real-evidence.js --evidence .agent-work/2026-11-24/uc03-real-tier/evidence/T054/campaign-1795528964143-campaign-all/` reported `EVIDENCE_CLEAN 4 case(s)` and `node dist/src/cli/real-tier-scan.js --dir ...` reported `SCAN_CLEAN`. Earlier runs 32–35 are retained as observations (fixed in #247, #249, #251). Only C01's plan/verification prompts were pre-approved by the operator.

### 6. Afterwards

Before any commit or PR from the session, run `node dist/src/cli/real-tier-scan.js --staged`; it must print `SCAN_CLEAN` and exit 0. It reads the endpoint from the profile or the environment, scans file names as well as contents, skips staged deletions, and on a hit prints only a location (hashed as `path-hmac:...` under the digest key when the path itself would reveal the endpoint or key) with `ENDPOINT_LEAK`, `CREDENTIAL_LEAK` or `DIGEST_KEY_LEAK`. `SCAN_CLEAN credential-unchecked` means `ANTHROPIC_API_KEY` was not set in that shell, so set it and rerun. Before publishing any real-tier evidence, and after any change to the endpoint, digest key or `privacy.additionalPrivateEndpoints`, also run `node dist/src/cli/real-tier-scan.js --all`; it must exit 0. Before every push, also run `node dist/src/cli/real-tier-scan.js --range <base>`, which scans every outgoing commit and its message; it must exit 0. T055 refreshed context in PR `#254` (`81e74d84`), followed by T011 (`5a4c6502`), T014's real half (`beceac99`), T039 (`#306` / `1754d5ba`), and T017 (user-approved 2026-11-28, custom-bug deferred, `#286` open); T018 closed after review; T019, T031, `G-RESTART`, full `C01–C17` suite acceptance, real custom-bug submission, and independent owner signatures remain open.
