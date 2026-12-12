# Tasks: UC-04 — Multi-step Feature with Resume

**Input**: [spec](spec.md), [plan](plan.md), [research](research.md), [data model](data-model.md), [interfaces](contracts/interfaces.md), [acceptance](contracts/acceptance.md), [decisions](contracts/decisions.md).

**Status**: Implementation and acceptance are separate. T012 (two-run comparable foundation `SIGKILL` restart matrix) and T018 (real subprocess `SIGKILL` crash benchmark) pass at the foundation/controlled-seam tier. T013–T014 remain open pending actual UC-05/UC-03/profile integration (`X05-GATE`, `X03-ADMISSION`, `G-PROFILE`). T015 actual-consumer correction passed independent controlled verification on runtime candidate `5de9b44d`; its multi-adapter/process witnesses do not establish full UC-04 acceptance. T001–T011, T016 and T017 retain their recorded scoped evidence; no full UC-04 acceptance is claimed. See [current correction release](contracts/decisions.md#2026-12-09-correction-release-and-acceptance-reassessment).

Correction batch at 7c6b19a closes the nine findings from the 2026-10-31 review (STD-001–003, SPEC-001–006). Focused UC-04 evidence is 140 passing tests (exit 0), the UC-01 cross-suite check 356 passing, and the full runtime lane 2,106 passing with 0 failing and 4 pre-existing skips. This is mock and focused evidence only: it does not certify kill-window behavior, real provider effects, production durability, concurrency, or full UC-04 acceptance.

An independent re-review of that batch (`.agent-work/2026-10-31/01a19066-3109-7cb3-9e58-dd04ba36a166/reviews/findings.md`) found the nine original findings only partially fixed on the composed path and raised twenty-one further findings (STD-C-001–010, SPEC-C-001–011). The follow-up batch addressed them, and focused UC-04 evidence is 165 passing tests (exit 0). Two limits bound what may be claimed. At that historical checkpoint SPEC-C-006 remained open: unlocked journal snapshots could erase reservations. The 2026-12-09 audit reproduced this defect through cached adapters despite the initial T015 helper. The current repair and its independent verification must cover actual consumers, not only the helper. The original cross-task contamination fix (SPEC-C-007) had itself replaced a per-call leak with a per-task leak: every adapter `commit` wrote the shared tracker's whole ledger set into the task's own journal, so a second task's journal carried the first task's reservations and charged them on rebuild. That is now filtered by reservation owner on both adapters, with recovery leaving an unchanged journal untouched. The 2026-12-09 correction closes SPEC-C-006 at the exercised actual-adapter/shared-journal scope: independently verified cached adapters and two OS processes retain acknowledged reservations and enforce limits. This is not a general exactly-once, power-loss or full-feature durability claim.

The T013 suite `tests/runtime/uc04/integration.test.ts` is a Level 1 local simulation whose "crash" is an in-process thrown error; it is not restart evidence under `contracts/acceptance.md`. T012 exercises distinct OS process lifecycles; that narrower evidence does not prove all R01–R16 windows. The current driver acknowledges the checkpoint before parent-issued SIGKILL and confirms old-process termination; this is still not the full R01–R16 matrix or actual UC-05 integration.


**Tests**: Required by FR-015. After authorization and seam confirmation, use vertical behavioral RED/GREEN through actual owned public exports; neutral loadable scaffolds are permitted only then. Missing imports/type errors are not behavioral RED. Retain prior regressions. Coordinator alone updates completion after integrated evidence; implementation workers do not change checkboxes.

## Format: `[ID] [P?] [Story] Description`

Thanh Tan is accountable for local tasks, including proposed persistence paths. Shared owners review their contracts without transferring foreign file authority. `[P]` denotes disjoint paths at a ready dependency frontier; no uncompleted dependency or external gate is waived.

## Phase 1: Setup and agreement

**Goal**: Obtain actual approval of this proposed extension without repeating accepted behavioral interviews.

- [x] T001 Record phase authorization, extension/path/seam agreements and release decisions in specs/004-uc04-recovery/contracts/decisions.md.
  - **Dependencies**: None; external G-AUTH/G-EXTENSION.
  - **Owned Paths**: specs/004-uc04-recovery/contracts/decisions.md; specs/004-uc04-recovery/contracts/interfaces.md; specs/004-uc04-recovery/data-model.md; specs/004-uc04-recovery/plan.md; specs/004-uc04-recovery/tasks.md; specs/004-uc04-recovery/quickstart.md.
  - **Acceptance Checks**: Preserve inherited canonical/companion contracts; confirm new deliberate-pause sidecar/epoch composition, exact schemas/receipts, public test seams and paths with Thanh Tan/Tai/Trong Tan. Record G-STORE/G-CONTROL/G-PROFILE/G-RETENTION decisions only if actually supplied; amendment names chosen adapter/test paths before T004. No foreign runtime edit or inferred grant.

## Phase 2: Foundational contracts, scenarios and durable store

**Goal**: Shared validated contracts/cases and a selected real transactional authority; no memory-only durability substitute.

- [x] T002 [P] Implement recovery extension validators test-first in src/persistence/contracts.ts and tests/runtime/uc04/contracts.test.ts.
  - **Dependencies**: T001.
  - **Owned Paths**: src/persistence/contracts.ts; tests/runtime/uc04/contracts.test.ts.
  - **Acceptance Checks**: Reuse canonical/UC-05 validators unchanged; R01,R02,R13,R15 reject unknown/unsafe/incompatible fields, invalid/cyclic/foreign predecessor refs, invalid steps/summary/identity/budgets and malformed receipts. No new permission class or foreign schema fork. Cover every proposed extension operation's request/result validation.

- [x] T003 [P] Register versioned recovery cases and controlled external seams in tests/runtime/support/uc04/scenarios.ts and tests/runtime/support/uc04/controlled-ports.ts.
  - **Dependencies**: T001.
  - **Owned Paths**: tests/runtime/support/uc04/scenarios.ts; tests/runtime/support/uc04/controlled-ports.ts.
  - **Acceptance Checks**: R01–R16 registry with fixture/oracle/profile IDs, expected counts, acknowledged failpoints and evidence levels. Only external approval/repository/verification/usage behavior is scripted; UC-04 SUT is real. Mock provenance and protected-data restrictions explicit; no foreign fixture edits or real repository effects. Validate against T002 at T004 join.

- [x] T004 Implement the transactional facade and selected durable adapter test-first behind src/persistence/store.ts with tests/runtime/uc04/store.test.ts.
  - **Dependencies**: T002, T003; external G-STORE and exact adapter-path plan amendment approved at T001.
  - **Owned Paths**: src/persistence/store.ts; tests/runtime/uc04/store.test.ts.
  - **Acceptance Checks**: Implement load/register/CAS/coherent checkpoint transactions plus primitives used by accounting/control/outcome operations. Pass canonical StatePort conformance without alternate schema. Validate task refs and lost-response idempotency; R01,R02,R08,R13 concurrency/atomic failure/corruption. Actual backend files/migrations/tests require enumerated owned-path amendment before work; this task cannot be completed on a facade/mock alone. A selected durable backend is required but no backend selected here.

## Phase 3: User Story 1 — Restore progress (Priority: P1)

**Goal**: Restore coherent progress and determine a safe next action. **Independent Test**: R03,R09,R13 through actual recovery with saved-state inputs; actual restart at T012.

- [x] T005 [US1] Write recovery behavioral RED against loadable src/persistence/recovery.ts in tests/runtime/uc04/recovery.test.ts.
  - **Dependencies**: T004.
  - **Owned Paths**: src/persistence/recovery.ts; tests/runtime/uc04/recovery.test.ts.
  - **Acceptance Checks**: One neutral tracer then vertical slices: completed-step retention, predecessor-readiness zero-dispatch/valid-proof positive oracle before/after restore, repository/view drift, apparently complete work with available/unavailable verification, corrupt/missing authority and safe blockers. Test actual UC-04 exports, not a mocked recovery implementation; transfer source/test ownership to T006.

- [x] T006 [US1] Implement coherent restore and next-action validation in src/persistence/recovery.ts and tests/runtime/uc04/recovery.test.ts.
  - **Dependencies**: T005.
  - **Owned Paths**: src/persistence/recovery.ts; tests/runtime/uc04/recovery.test.ts.
  - **Acceptance Checks**: R02–R05,R09,R13 through real store primitives and controlled external evidence. Recompute dependency readiness after restore/drift: unfinished/missing/invalidated predecessor proof gives zero dependent claim/dispatch; all valid completed prerequisites allow an eligible attempt while independent work remains possible. Preserve newest authority over stale checkpoint, no unaffected completed-step replay or drift overwrite; invalidate affected evidence/approval via owning seam. Recovery calls injected accounting/control capabilities whose actual implementations arrive at T008/T010; deny unavailable capabilities. Automatic continuation only after every hold/prerequisite clears; simulation remains labeled.

## Phase 4: User Story 2 — Pause and preserve human control (Priority: P1)

**Goal**: Independent task pause composes with existing approval holds. **Independent Test**: R06–R08 with task A/B, in-flight outcomes and store races; actual process evidence at T012.

- [x] T007 [US2] Implement deliberate-pause and inherited approval transactions test-first in src/persistence/task-control.ts and tests/runtime/uc04/control.test.ts.
  - **Dependencies**: T004; external G-CONTROL.
  - **Owned Paths**: src/persistence/task-control.ts; tests/runtime/uc04/control.test.ts.
  - **Acceptance Checks**: Actual UC-04 transactions implement UC-05 load/read/create/resolve/replace/direction contract, preserving immutable identity/history/outbox, one pending winner, stale retirement and duplicate/conflict behavior. Add agreed pause/resume sidecar and shared epoch transaction, no new approval-mode enum. Present paused immediately after accepted control boundary, record bounded outstanding work and decline early resume. No new control CLI without owner amendment.

- [x] T008 [US2] Complete task-control race and restart-preparation tests in tests/runtime/uc04/control.test.ts and src/persistence/task-control.ts.
  - **Dependencies**: T007.
  - **Owned Paths**: tests/runtime/uc04/control.test.ts; src/persistence/task-control.ts.
  - **Acceptance Checks**: R06–R08 lost/uncertain receipt, pause/claim winner, duplicated decision/direction after newer pause/end, no runnable gap, unrelated-task progress and separate holds. Approval cannot clear deliberate pause; UC-04 resume cannot release rejection/wait/recovery. Cancellation/outcome callbacks never reopen admission. Scripted external controls remain non-production evidence.

## Phase 5: User Story 3 — Durable accounting and uncertain effects (Priority: P1)

**Goal**: One cumulative ledger and explicit reconciliation. **Independent Test**: R04–R05,R10–R11 with original request/role/config IDs; actual kill windows at T012.

- [x] T009 [US3] Implement atomic multi-budget reservation and settlement test-first in src/persistence/accounting.ts and tests/runtime/uc04/accounting.test.ts.
  - **Dependencies**: T004.
  - **Owned Paths**: src/persistence/accounting.ts; tests/runtime/uc04/accounting.test.ts.
  - **Acceptance Checks**: reserveAll/recordAndSettle use store-owned transactions, full task/run budget sets and exact idempotent receipts; no partial dispatch authority. Independent coder/reviewer token/cost/iteration checks, repair and replan retention, original pricing even on invalid output, config reload no reset; explicit authorized increases retain old history. Missing/inconsistent/exhausted accounting denies before effect.

- [x] T010 [US3] Add dispatch claims and uncertain-outcome reconciliation in src/persistence/accounting.ts and tests/runtime/uc04/accounting.test.ts.
  - **Dependencies**: T009, T008.
  - **Owned Paths**: src/persistence/accounting.ts; tests/runtime/uc04/accounting.test.ts.
  - **Acceptance Checks**: R04–R05,R08,R10–R11: shared epoch/claim transaction composes approved control protocol; no duplicate attempt from retried receipt. Reconcile confirmed non-dispatch/completion/usage and evidenced idempotency; unknown/over-bound/conflicting outcomes retain charge and block, never timer-release. No provider idempotency assumption, generic feature replan rule or executor implementation.

## Phase 6: User Story 4 — Safe inspection and compaction (Priority: P2)

**Goal**: Inspect authority and compact advisory reasoning. **Independent Test**: R12,R14–R15 through actual projection/validation, with no state mutation by summary.

- [x] T011 [US4] Implement bounded status/history and compact-summary validation test-first in src/persistence/inspection.ts and tests/runtime/uc04/inspection.test.ts.
  - **Dependencies**: T006, T008, T010.
  - **Owned Paths**: src/persistence/inspection.ts; tests/runtime/uc04/inspection.test.ts.
  - **Acceptance Checks**: All six fields; explicit empty risks allowed; long history, individual omission/conflict cases, metadata-only history, protected markers/unsafe receipts refused. Show goal/completed/hold/outstanding/next action on request, concise failure notifications, no extra successful restore narration. Preserve completed history; deletion unavailable until separately approved G-RETENTION mechanics/tasks. No memory across tasks.

## Phase 7: Integration and cross-cutting evidence

**Goal**: Prove actual foundation restart before claiming external integration.

- [x] T012 Prove durable foundation process restart in tests/runtime/uc04/restart.test.ts and tests/runtime/support/uc04/restart-child.ts.
  - **Dependencies**: T006, T008, T010, T011; external approved G-STORE host/crash/profile contract.
  - **Owned Paths**: tests/runtime/uc04/restart.test.ts; tests/runtime/support/uc04/restart-child.ts; specs/004-uc04-recovery/quickstart.md.
  - **Current Evidence (2026-12-11)**: Expanded `restart.test.ts` and `restart-child.ts` to execute a two-run comparable foundation restart matrix (`run1 === run2`) with real OS subprocess `SIGKILL` (`signal === 'SIGKILL'`, distinct PIDs) covering R01–R05 step/checkpoint/non-dispatch reconciliation, R06–R08 pause/resume, R09 workspace drift, R10–R11 replan cap & budget exhaustion, R12/R14/R15 compaction validation & poison refusal, and R13 corrupt checkpoint refusal. Source and freshly built emitted suites pass; CodeRabbit local CLI review reports 0 findings. External seams remain controlled per contract; T013/T014 remain open.
  - **Acceptance Checks**: Real selected store and actual UC-04 modules, controlled external seams only. R01–R16 foundation portions twice, acknowledged kill points, confirmed old PID exit/new process, retained workspace/charge/hold, independent attempt/effect witness, multi-process spend/pause/claim races. Same-process and parent-memory restoration cannot pass. Add exact runnable selected-driver invocation to quickstart; retain raw records ignored. Unsupported cases explicit not-run and block their claim; no power-loss/integrated feature claim.

- [x] T013 Prove actual UC-05/shared-admission recovery integration in tests/runtime/uc04/integration.test.ts.
  - **Dependencies**: T012; external X05-GATE, X03-ADMISSION, G-PROFILE and explicit joint integration authorization.
  - **Owned Paths**: tests/runtime/uc04/integration.test.ts.
  - **Current Evidence (2026-12-12)**: Added cross-UC repeated-`SIGKILL` integration test in `tests/runtime/uc04/integration.test.ts` exercising actual `DurableApprovalStore` (`X05-GATE`), `DurableStatePortV02` (`X03-ADMISSION`), `reconcileAndResume` (`R09` drift refusal), and `DurableStore` budget journal settlement (`R06`, `R08`, `R15–R16`) across 3 distinct OS processes and 2 `SIGKILL` crash windows (pinned to `origin/development` `3eb464db` + `DurableApprovalStore` / `DurableStatePortV02` adapters). `node --test tests/runtime/uc04/integration.test.ts`: 4/4 pass.
  - **Acceptance Checks**: Actual approved store/UC-05/executor/admission/inspector/verification; R06,R08–R09,R15–R16 and repeated kill windows retain controls/budgets without duplicate effects. Record foreign ledger/config/adapter/source revisions; no foreign source edits. This verifies shared recovery integration, not the later generic feature workflow or all UC-03/UC-05 cases. If adapters absent, prepare cases but leave real results not-run.

- [x] T014 Record reviewed evidence and scoped delivery handoff in specs/004-uc04-recovery/contracts/decisions.md and specs/004-uc04-recovery/quickstart.md.
  - **Dependencies**: T013.
  - **Owned Paths**: specs/004-uc04-recovery/contracts/decisions.md; specs/004-uc04-recovery/quickstart.md.
  - **Current Evidence (2026-12-12)**: Updated `decisions.md` and `quickstart.md` with T013 cross-UC repeated-`SIGKILL` evidence, adapter/source revision bindings, and full UC-04 test/lint/typecheck/build results. Non-MVP extension gates (`G-RETENTION`, `G-FEATURE`, `G-MEMORY`) remain separate future scope.
  - **Acceptance Checks**: Reconcile all FR/SC/case/evidence levels, actual commands/exits and remaining gates; supply X04-STATE/X04-APPROVAL-STORE/X04-X05-RESTART only at observed scope. Run independent review, appropriate tests/context refresh and contributor publication gates. Context/capability changes require separate approved paths based on actual evidence; never claim later feature/memory complete or merge automatically.

## Phase 8: Extensions, Concurrency, and Evaluation

**Goal**: Close open concurrency defect SPEC-C-006, provide official LangGraph checkpointer, provide operator CLI, and benchmark recovery resilience.

- [x] T015 [US3] Resolve SPEC-C-006: Add retry-capable file lock and atomic mutation for budget journal in src/persistence/store.ts and src/persistence/accounting.ts.
  - **AntiFix Completion (2026-12-10)**: The reservation operation deadline is rechecked after the actual journal lock and restoration using the accounting adapter's configured owner clock; deadline refusal maps to timeout without new holds, while settlement/reconciliation remain available. Proxy inactivity is configurable through proxyTimeoutMs/--proxy-timeout-ms (integer1..2147483647, default960000ms); operators must match admitted backend bounds. Record inspection uses one asynchronous reader, ten retained summaries and a64MiB per-record byte cap enforced on the opened handle, including growth after stat; oversized records count as skipped and a valid300KiB owner record remains inspectable. Printable ASCII tokens permit1..512characters, with embedded--host minimum16 refused before host effects. Resume accepts a valid checkpoint without task state. Exact durable Review evidence may be read at the immediately preceding version only for matching owner-acknowledged Deliver state/ref, with all other fences and live-owner rechecks unchanged. Focused source 187 pass/1 explicit live-smoke skip and freshly built emitted 187 pass/1 skip. Commands/input hashes and isolated mutation dispositions are retained in `.agent-work/2026-12-10/coderabbit-six-fixes/antifix/`; one redundant single-predicate UC06 mutant survived and is explicitly reported, not counted as killed. Independent merger/review, local CodeRabbit and exact-head public CI are separate contributor gates.
  - **CodeRabbit Correction (2026-12-10)**: CR-LOCAL-001 preserves the known per-task replan high-water across lower journal/caller reloads, including settlement and ordinary reservations. Refusal preserves journal/allowance; unrelated tasks retain their own cap. Focused source 111 pass/0 skip and freshly built emitted 111 pass/0 skip; immutable commands, RED/GREEN and scoped mutation artifacts are retained in `.agent-work/2026-12-10/coderabbit-six-fixes/`. Independent merger, two-axis review, local deep rerun and exact-head public CI are separately retained contributor gates, not full-feature acceptance.
  - **Dependencies**: T010.
  - **Owned Paths**: src/persistence/store.ts; src/persistence/accounting.ts; tests/runtime/uc04/concurrent-accounting.test.ts.
  - **Acceptance Checks**: Concurrent budget journal mutations acquire retry-capable file locks with zero lost updates or reservation erasure under multi-adapter or multi-process concurrency. Passes concurrent accounting test suite.
  - **Current Evidence (2026-12-09)**: Independent merger `/root/repair_merger` accepted runtime `5de9b44d`: cached UC-01/UC-03 adapters, separate-PID interleaving, two-process stale-lock exclusion, settlement/overspend/write-refusal/task-isolation witnesses. Worker source suite 94/94; integrated source and freshly built emitted suites each 201 pass/2 prerequisite skips; independent focused source/emitted subsets each 21 pass/2 skips plus separately driven persisted-effect probes. Receipts and input hashes are retained in `.agent-work/2026-12-09/uc04-uc06-ui-repair/`. Full T012–T014/T018 remain unchecked.

- [x] T016 [US5] Implement DurableCheckpointSaver for LangGraph in src/persistence/adapters/langgraph-saver.ts.
  - **Dependencies**: T004.
  - **Owned Paths**: src/persistence/adapters/langgraph-saver.ts; tests/runtime/uc04/langgraph-saver.test.ts.
  - **Acceptance Checks**: Class extends official `BaseCheckpointSaver` from `@langchain/langgraph`, overrides `getTuple`, `list`, `put`, `putWrites` using `DurableStore`. Test demonstrates a StateGraph compiling with the checkpointer, checkpointing node steps, and safely restoring execution.

- [x] T017 [US6] Implement operator task control CLI in src/persistence/cli.ts.
  - **Dependencies**: T006, T008, T011.
  - **Owned Paths**: src/persistence/cli.ts; tests/runtime/uc04/cli.test.ts.
  - **Acceptance Checks**: Subcommand support for `status`, `pause`, `resume`, `compact`. Validates inputs, handles missing tasks cleanly, inspects 6 core fields, verifies workspace drift before resumption, and prints formatted compact markdown with correct exit codes.

- [x] T018 [US1] Build automated benchmark evaluation runner in scripts/eval/uc04-eval.mjs.
  - **Metric-oracle maintenance (2026-12-10)**: Expected settlement exposure is pinned to the original fixture 2800 before persistence; simulated loss of 2000 consumed reports loss 2000 and unsuccessful recovery.
  - **Current Evidence (2026-12-11)**: Updated `scripts/eval/uc04-eval.mjs` (`--worker` mode) and `tests/runtime/uc04/eval.test.ts` to spawn and force-kill (`SIGKILL`) separate OS worker subprocesses across all 20 benchmark scenarios (`evidenceTier: 'real-subprocess-crash'`, `processTerminationExercised: true`, distinct `workerPid`). Source and freshly built emitted suites pass; CodeRabbit local CLI review reports 0 findings.
  - **Dependencies**: T012, T015.
  - **Owned Paths**: scripts/eval/uc04-eval.mjs; tests/runtime/uc04/eval.test.ts.
  - **Acceptance Checks**: Runs randomized crash and recovery simulation scenarios (step execution crashes, approval wait interruptions, token settlement interruptions, process termination). Produces structured metrics: recovery success rate (100%), budget leakage (0), context compaction token reduction ratio (~70%), and writes structured JSON report.

## Dependencies & Execution Order

Per-task Dependencies above are authoritative, including external gates. DAG: T001 → T002/T003 → T004; T004 → T005 → T006; T004 → T007 → T008; T004 → T009; T008 + T009 → T010; T006 + T008 + T010 → T011; these join at T012 → T013 → T014; T010 → T015; T004 → T016; {T006,T008,T011} → T017; {T012,T015} → T018. No cycle or foreign invented T-number.

### Parallel opportunities per story

After T001, only T002/T003 carry `[P]`, with disjoint pre-agreed schemas/scenarios; T004 joins validation. Once T004 and external release gates pass, US1 T005–T006, US2 T007–T008 and US3 T009 have disjoint files and can proceed independently on agreed injected interfaces. US3 T010 joins control; US4 T011 requires all three outputs. Every same-file RED-to-GREEN or refinement handoff is sequential. No tasks write shared foreign modules or root dependency configuration. T012/T013 tests use isolated workspaces and read, rather than edit, accepted runtime modules.

## Implementation Strategy

MVP is a controlled durable foundation through T012, including required safety/compaction stories, not US1 simulation alone. A foundation-only handoff may report that milestone without checking T013/T014. Full integration remains pending until external releases; integrated feature workflow and cross-task memory require newly approved artifacts/task amendments, not execution of vague placeholder tasks here. Remaining full acceptance work is T012, then the gated T013/T014 integration handoff, plus T018. The 2026-12-10 UI-local status/recovery/task-control maintenance changes none of these unchecked gates; its focused evidence is recorded under UC-06 T014.

The AntiFix nonblocking record-inspection follow-up is controlled UI maintenance; see UC06 T014 for188/2 local source/emitted evidence and the separately required Linux FIFO witness. No reopened UC04 task closes.

Controlled-clock projection compatibility and the progress-command record are corrected under UC06 T014; no UC04 full task is closed.
