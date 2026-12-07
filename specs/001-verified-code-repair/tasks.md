# Tasks: UC-03 — Verified Code Repair

**Input**: Design documents from `/specs/001-verified-code-repair/`.
**Prerequisites**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md), [interfaces](contracts/interfaces.md), [acceptance](contracts/acceptance.md).
**Status**: The separately authorized 2026-10-28 intake batch T011/T012 is complete locally after neutral source/emitted RED, 25 direct tests, 14 actual receiver checks, 587 source/emitted regressions and independent Spec/Standards reviews with zero findings; see [scoped evidence](quickstart.md#scoped-supplied-task-intake-and-receiver-evidence--2026-10-28). Full contributor publication/CI remains a separate gate. Phase 1 (T001–T002) completed; Phase 2 (T003–T004) authorized on 2026-10-16 (Asia/Saigon); Phase 3 (T005–T014) authorized on 2026-10-18; Phase 4 (T015–T018) authorized on 2026-10-21; and Phase 5 (T019–T025) authorized on 2026-10-22. Real-only T024–T025 prerequisites and Phase 6 remain gated. The atomic-admission design and task preparation were approved on 2026-10-22; tasks T037–T066 passed two independent planning reviews. The user released T037–T041 first, now complete locally through the specified T041 behavioral RED checkpoint, then released mock-backed T042–T066 and T022 on 2026-10-23; T042-T061 and prerequisite T022 are checked after scoped integrated verification. T062 is complete at its integrated behavioral RED checkpoint: typecheck and build pass; source and emitted tests each report 197 passed and eight intended assertion failures. Evidence is under `.agent-work/2026-10-25/uc03-t062-t066-preflight/t062-integration-evidence.md`. T063 is complete at GREEN after its per-check admission correction at 8e49ce4 (source/emitted 223/223; scoped typecheck/build pass) and T064 is complete at its integrated behavioral RED checkpoint; T065 is complete after integrated mechanical acceptance at f75122634c24fc64d67eb48b74ffaa01d9c55c71; T066 remains unchecked because Spec R2 finding SPEC-R1-003 leaves required Section 10 acceptance unestablished; see `.agent-work/2026-10-26/uc03-t062-t066-merger/targeted-gap-diagnosis-r3.md`. Real gates and Phase 6 remain gated. Completion is recorded only after integrated checks; see [decisions](contracts/decisions.md).
**Historical 2026-10-23 local stopping point**: T049–T052 are complete locally after integrated focused verification. Source and emitted repository/Docker/model suites each pass 261/261; typecheck, scoped lint and build pass. Independent final Standards R5 and Spec R5 report zero P0/P1/P2 findings. The 19-file snapshot pins HEAD 4cb41234c02fb7fd968905c8341ffba1c0ce7ba3 plus the reviewed working tree. The separately labelled new T051 neutral replay has clean typecheck/build, two positive assertion failures in source/emitted tests, and byte-exact GREEN restoration; it does not rewrite the original compile-deficient historical checkpoint. Evidence: `.agent-work/2026-10-23/uc03-t048-t052/sol-rejection-fix/handoff.md`, `.agent-work/2026-10-23/uc03-t048-t052/reviews/{final-standards-r5,final-spec-r5}.md`, and `.agent-work/2026-10-23/uc03-t048-t052/final-review-r5-snapshot.json`. T048 was inherited complete and preserved. T053–T066 and T022 remain unfinished; no successor implementation or full Phase 5 acceptance is claimed. The historical ba1122f full gate failed seven of 1,541 tests. The user subsequently authorized three bounded publication repairs, no reviews, and manual draft creation with four intentional guard REDs retained; current evidence is in context/progress_checker.md. T022 remains incomplete.
**Historical 2026-10-24 local stopping point**: T053-T056 are complete locally after combined verification at HEAD 8007bbbb09ca1b424a619b155507dcc80b68dd6c plus the ten inputs in `review-r3-snapshot.json`. Source and emitted fixture/conformance/CLI suites each pass 154/154 (121 fixture and 33 CLI); typecheck, focused lint and build pass. Independent Standards R3 and Spec R3 report no unresolved P0/P1/P2 findings and scope-limited convergence. Exact commands, exit statuses and hashes are retained locally under `.agent-work/2026-10-24/uc03-t052-t056/merger-r3/` and `reviews/`. Separate pinned neutral replays record assertion-only source/emitted failures, passing typecheck/build and byte-exact GREEN restoration; historical T053/T055 RED limitations remain explicit. T052 was already complete and preserved. T057 onward and T022 remain incomplete and unreleased by this run; real adapters, production configuration, actual containment/restart, full Phase 5 acceptance and Phase 6 remain gated. Contributor publication and full runtime/contributor/CI gates are separate.
**Historical Publication status**: Publication at 9a47420 on fresh `feat/uc03-versioned-fixtures-presentation` (base 524c368, including UC-04 foundation) passed context/typecheck/full lint/build. Runtime reported 1,669 tests: 1,660 passed, five failed and four skipped. The stale approval catalog count was separately repaired from 267 to 273 with source/emitted acceptance 2/2; all 104 real/restart vectors remain not-run. Four intentional T022 guard REDs remain outside this scope and block normal publication. No PR was created, contributor checks/remote CI were not run, and no passing final full-gate claim is made. Source transfer preserves the scoped Git blobs; newline/HEAD changes and one mixed-newline test hash limitation are recorded in local `publication-source-transfer.json`. Full gate logs and focused catalog repair evidence remain under the local session.
**2026-10-25 pre-T062 local stopping point**: T057-T061 and prerequisite T022 are complete locally. Final Standards R3 and Spec R3 report zero P0/P1/P2 findings against `.agent-work/2026-10-25/uc03-sol-corrections/effects-merger/review-snapshot.json` (SHA-256 `66bc2c1788eec6e45cc12fccf07326eaa0c63d1123c5ad70ca7463703e6d9586`; HEAD `c058ef1d4d3ce46cd4788c8d7f257b9e6b2bf732` plus the uncommitted candidate), verified 30/30 unchanged before documentation edits. Reports: `.agent-work/2026-10-25/uc03-sol-corrections/reviews/final-standards-r3.md` and `final-spec-r3.md`. Final effect-focused source/emitted checks pass 413/413 each and the independent effect reproducer passes 6/6; exact commands/exits are in `.agent-work/2026-10-25/uc03-sol-corrections/effects-merger/replay-results.json`. Typecheck, build and scoped lint exit 0 in `.agent-work/2026-10-25/uc03-sol-corrections/t022-effects/checks.json`. The earlier broader repair/receiver source/emitted selection passed 470/470 each (`.agent-work/2026-10-25/uc03-sol-corrections/t061-finish/checks.json`); it is separate historical evidence, not the final 413-test selection. Neutral checkpoints remain historical: `.agent-work/2026-10-25/uc03-per-task/t057/t057-red.md` records five assertion-only failures, `t059/t059-red.md` distinguishes four new v0.2 failures from four inherited v0.1 failures, and `t060/t060-red.md` records three pre-migration consumer assertion failures; source/emitted runs reached assertions with clean typecheck/build. T058 journal-forwarding and T022/T061 corrections are included in the R3 candidate. T062–T066 remain unchecked; this pre-T062 stopping point did not itself release successor work. No current full runtime/contributor suite, publication or CI pass is claimed. Real adapters, production configuration, durable persistence, actual containment/restart, full Phase 5 acceptance and Phase 6 remain gated.
**Tests**: Required by FR-013 and repository test-first guidance. Each implementation task demonstrates its behavioral RED before GREEN; a missing module/collection failure is not a valid behavioral RED. Bootstrap commands are available in quickstart.md; behavioral product-runtime commands remain future work.
**Phase 1 evidence**: [Initial verification](https://github.com/pminhtaiii/slop-loop/blob/ee5be9b147efb44511b8e65ece375fc904c5f062/docs/verification/2026-10-16-verified-code-repair-phase1.md) records integrated checks and independent review for T001–T002. Current pnpm verification and future evidence outputs under `docs/verification/` are intentionally local-only and must not be force-added. The T019–T025 authorization is historical and does not release T026–T034 or the separate amendment implementation.
**Organization**: User-story phases follow Spec Kit; priorities do not override DAG edges or permit delayed safety gates. US3 is P1 despite its section position. Final phase integrates all stories.

## Format: `[ID] [P?] [Story] Description`

The historical IDs T001–T036 retain their statuses. The amendment adds IDs T037–T066; the user separately released T037–T041, completed locally through T041's intentional behavioral RED checkpoint, then released mock-backed T042–T066 and T022. T042-T062 and prerequisite T022 are locally verified; T063 is checked after its current per-check admission correction at 8e49ce4; T064 is checked at its recorded checkpoint, T065 is checked after integrated mechanical verification, and T066 remains unchecked because Spec R2 finding SPEC-R1-003 leaves required Section 10 acceptance unestablished; see `.agent-work/2026-10-26/uc03-t062-t066-merger/targeted-gap-diagnosis-r3.md`. `[P]` means disjoint owned files and parallel eligibility **only at a ready frontier with all listed dependencies already satisfied**; it never bypasses prerequisites. Dependencies below are authoritative edges, not phase-wide barriers. Only checked tasks with integrated verification evidence count as completed dependencies.

Tai is accountable for all local tasks, including shared foundation. Named lanes (contracts, tools, model, reviewer, workflow, evaluation) describe possible future delegation under Tai; they do not assign new colleagues. Thanh Tan and Trong Tan own external deliverables only. Parallel opportunities assume Tai delegates disjoint ready work; no worker gets remote authority. Only the coordinator changes checkboxes after integrated evidence passes.

## Phase 1: Setup (Shared Infrastructure)

- [X] T001 Record reviewed decisions and owner agreement in specs/001-verified-code-repair/contracts/decisions.md before implementation.
  - **Owner**: Tai, coordinating Thanh Tan (UC-04) and Trong Tan (UC-05).
  - **Dependencies**: None; review task can start immediately.
  - **Owned Paths**: specs/001-verified-code-repair/contracts/decisions.md; plan.md; research.md; data-model.md; contracts/interfaces.md; tasks.md (coordinator-only approval amendments).
  - **Acceptance Checks**: Record accepted feature/contract v0.1 revisions, shared path ownership, Tai's reviewer responsibility, UC-05 fix-plan binding and UC-04 accounting semantics; resolve placeholder constitution governance and preserve the accepted ADR-0004 decisions from upstream 5a81b3a; obtain agreement on concrete binding/accounting rather than reopen accepted behavior. Record exact bootstrap toolchain choices. Per the user-approved Phase 1 amendment, provider/storage/platform/isolation/retention/evaluation choices and finite trusted production configuration may remain explicit release blockers before real execution, rather than blockers to T002 build setup. Link actual foreign ledgers when available; do not fabricate external task IDs. Revise draft if owners disagree; no runtime edits under unresolved choices.

- [X] T002 Establish the selected strict TypeScript/LangGraph build in package.json, tsconfig.json and the selected lockfile.
  - **Owner**: Tai / bootstrap lane.
  - **Dependencies**: T001.
  - **Owned Paths**: package.json; tsconfig.json; selected package-manager lockfile; selected lint/build config; .github/workflows/runtime-checks.yml.
  - **Acceptance Checks**: Install only selected versions; document exact build, focused runtime-test, lint and strict compiler commands in quickstart.md through coordinator handoff. CI runs strict compiler and mechanical lint. Existing contributor helpers stay runnable. No provider secret in repository config. A scaffold is not UC-03 acceptance.

## Phase 2: Foundational (Minimal Development Prerequisites)

- [X] T003 Implement canonical contract validators and conformance vectors in src/contracts/foundation/uc03.ts and tests/runtime/contract/uc03.test.ts.
  - **Owner**: Tai / contracts lane; UC-04/UC-05 owners review their ports.
  - **Dependencies**: T001, T002.
  - **Owned Paths**: src/contracts/foundation/uc03.ts; tests/runtime/contract/uc03.test.ts.
  - **Acceptance Checks**: Behavioral tests reject malformed input/model/review/checkpoint/action data, invalid finite limits, stale digests and invalid transitions; agree envelope/version and typed outcomes from interfaces.md. One schema suite applies unchanged to mocks and real adapters. No persistence or approval implementation here. Include CommandView admission/digest and ProviderRequest role, finite ceilings, pre-dispatch reservation refs, observed/uncertain usage vectors from the revised data model; no provider call may accept a post-call estimate as authority.

- [X] T004 Build controlled port mocks in tests/runtime/support/uc03/ and verify them in tests/runtime/contract/uc03-mocks.test.ts.
  - **Owner**: Tai / test-support lane.
  - **Dependencies**: T003.
  - **Owned Paths**: tests/runtime/support/uc03/; tests/runtime/contract/uc03-mocks.test.ts.
  - **Acceptance Checks**: MemoryStatePort, ScriptedApprovalPort, ScriptedModelPort, FakeRepositoryPort and ScriptedReviewerPort pass accepted schema vectors; cover CAS conflict, reservations, stale/denied decisions, failures and partial evidence with explicit finite profiles. No real commands/network/durable-store claim. Mark mock provenance and reject production fallback. Replacement tasks T025/T028/T030/T032 are documented. State mocks support atomic multi-budget reservation and interrupted provider requests; model/reviewer spies count attempted dispatches, including zero-call missing/exhausted-budget cases. These remain simulated accounting, not real durability evidence.

**Checkpoint**: After T004, all three stories can develop independently against the same contracts. Real shared components below are not prerequisites for mock-backed story work. Contract signoff is not a claim those components exist.

## Phase 3: User Story 1 - Receive a verified localized fix (Priority: P1)

**Goal**: Validated task to evidence-backed final result. **Independent Test**: C01/C02/C16 through the injected route; real acceptance at T028. The mock milestone alone is not a delivered verified fix.

- [X] T005 [P] [US1] Prepare public seeded bug and input fixtures in fixtures/uc03/success/ and fixtures/uc03/input/.
  - **Owner**: Tai / evaluation-fixture lane.
  - **Dependencies**: T004.
  - **Owned Paths**: fixtures/uc03/success/; fixtures/uc03/input/.
  - **Acceptance Checks**: Task declares reproduction/criteria/check-set; public Python/pytest source has localized bug, failing reproduction and required existing passing checks. Include missing/ambiguous input, non-reproduction and collection-error vectors. No hidden answers in agent-visible files; no pytest execution until real guard is integrated (T024/T028).

- [X] T006 [P] [US1] Build Docker workspace lifecycle and structured executor in src/foundation/docker-workspace.ts.
  - **Owner**: Tai / container lane (shared foundation).
  - **Dependencies**: T004.
  - **Owned Paths**: src/foundation/docker-workspace.ts; tests/runtime/unit/docker-workspace.test.ts; docker/uc03/Dockerfile; docker/uc03/profile.json.
  - **Acceptance Checks**: Test-first fake-controller checks enforce the interfaces.md command-view boundary: canonical repository writable only by trusted patches without repository-code execution, protected paths/content excluded before view creation, byte-identical admitted source/tests mounted read-only for every repository command, only scratch writable, no writable source overlay or canonical-volume access. Enforce non-root/read-only root, prepared image, network none, finite resources and absent host/socket/credential/grader mounts. Reject stale views and required files with protected content; no silent executable-source redaction. Preserve canonical workspace identity through UC-04 resume and invalidate derived views on change. Actual malicious-pytest read/write/isolation proof awaits T024; no real repository execution before that gate.
  - **Verification Evidence (2026-11-29)**: The independent merger accepted the controlled-tier closure at `b6b0b06e` (ticket #317). The worker appended tests covering three things: the checked-in profile and Dockerfile containment contract, workspace identity when a fresh manager resumes under UC-04, and release of the view volume. `node --test tests/runtime/unit/docker-workspace.test.ts` passes 98/98 and `tsc --noEmit` exits 0. The real malicious-pytest proof is owned by T024 (component) and T031 (integrated); this records no real-tier claim. Verdict: `.agent-work/2026-11-29/uc03-ledger-closeout/merger/T006-verdict.md`.

- [X] T007 [P] [US1] Implement controlled repository operations in src/foundation/repository-tools.ts.
  - **Owner**: Tai / repository-tools lane (shared foundation).
  - **Dependencies**: T004.
  - **Owned Paths**: src/foundation/repository-tools.ts; tests/runtime/unit/repository-tools.test.ts.
  - **Acceptance Checks**: Test-first injected-executor suite covers list/read/search/unified patch, test commands and diff inspection; canonical paths and new-file parents rechecked; protected paths/content sanitized or denied; existing tests cannot be weakened; patch breadth and argv validated without shell. Tool calls require ExecutionGuard capability, never expose raw process access. Use T004 ports/executor spy until T024. Trusted patch path never runs repository hooks/plugins with writable canonical access. Build/check admitted command-view digests, exclude protected content before copying and reject stale or semantically changed source; commands get no canonical writable mount. Verify failed pytest write attempts cannot be promoted from scratch into canonical source/tests.
  - **Verification Evidence (2026-11-29)**: The independent merger accepted the controlled-tier closure at `1f1ede50` (ticket #318). Production code was unchanged. The worker appended seven tests covering:
    - an end-to-end unified patch with guarded diff inspection;
    - rechecking canonical paths and new-file parents;
    - protected-content denial;
    - refusal of edits that weaken existing tests;
    - patch-breadth limits and shell-free argv;
    - command-view digests and rejection of stale views;
    - no promotion of a failed pytest run's scratch writes.

    `node --test tests/runtime/unit/repository-tools.test.ts` passes 82/82 and `tsc --noEmit` exits 0. This records no real-tier claim. Verdict: `.agent-work/2026-11-29/uc03-ledger-closeout/merger/T007-verdict.md`.

- [X] T008 [P] [US1] Implement validated host model boundary in src/foundation/model.ts.
  - **Owner**: Tai / model lane (shared foundation).
  - **Dependencies**: T004.
  - **Owned Paths**: src/foundation/model.ts; tests/runtime/unit/model.test.ts.
  - **Acceptance Checks**: Invalid outputs cannot dispatch tools; validated proposals receive approved bounded evidence/provenance and usage/cost; provider config stays on host. Test provider stub errors/timeouts/injection handling. T028 separately exercises real configured model; no delegated coding-agent product. Implement the host-provider budget protocol in interfaces.md for every coder request: stable providerRequestId, enforced conservative input/output token/cost ceilings and pricing/config IDs, atomic UC-04 reservation before network, observed billable usage settlement even on invalid output, charged uncertain timeout/crash requests and no blind replay. Stub/spy tests assert zero dispatch on missing/exhausted/inconsistent budgets and no dispatch on partial reservation; no permissive retry fallback.
  - **Verification Evidence (2026-11-29)**: The independent merger accepted the controlled-tier closure at `20ea8929` (ticket #319). Production code is unchanged, and source inspection shows the only outbound call is the injected transport. The worker appended eight tests covering:
    - settlement of invalid outputs;
    - provider config staying on the host;
    - enforcement of the config and pricing IDs;
    - zero dispatch when a budget is missing, exhausted or only partly reserved;
    - timeout holds that block replay and follow-up requests.

    `node --test tests/runtime/unit/model.test.ts` passes 121/121 and `tsc --noEmit` exits 0. The real configured model remains T028's. Verdict: `.agent-work/2026-11-29/uc03-ledger-closeout/merger/T008-verdict.md`.
  - **Open gap (2026-11-30, PR #336 review)**: T008 stays unchecked. When a provider reports usage above the request cap, the V02 port records an `uncertain` hold with zero consumed (`src/foundation/model-v02.ts` `accounted` gate). The test `HostModelPortV02 post-network overcap` asserts that behaviour. Under the host-provider budget protocol, that usage is observed usage and must be settled (step 3), because uncertain holds are limited to timeout, crash or missing usage (step 4). The UC-03 port cannot fix this alone. The durable ledger refuses any `settle` above the reserved amount or past the ledger limit (`src/persistence/adapters/state-port-v02-ledgers.ts`, and its mock twin in `tests/runtime/support/uc03/memory-state.ts`), so loosening the gate would record nothing at all. The next step needs a UC-04 decision. Either UC-04 allows an over-reservation settlement, which would block further reservations until reconciliation, or step 4 is amended to treat over-envelope usage as a legitimate hold. Analysis: `.agent-work/2026-11-29/uc03-ledger-closeout/T008-cr/analysis.md`.
  - **Gap closed (2026-12-01)**: Under owner decision 1 of "UC-04 boundary decisions for T008 and T066 — 2026-11-30", a response that reports usage now settles as observed. The ledger's consumed rises by the observed usage, capped at the ledger limit (`src/persistence/adapters/state-port-v02-ledgers.ts` and its controlled twin), so an over-cap response exhausts the ledger and the next request is refused with zero dispatch. The journal receipt keeps the full observed usage. `executeTransport` still validates the usage shape and marks over-cap content invalid. New tests cover the model and reviewer over-cap paths and durable/twin parity. The independent merger accepted the candidate: focused unit suites 143/143, `atomic-admission*` 190/190, `tsc --noEmit`, eslint and prettier exit 0. Verdict: `.agent-work/2026-11-30/uc03-overcap-settlement/merger/T008-overcap-verdict.md`. Controlled tier only; the real configured model remains T028's.

- [X] T009 [P] [US1] Implement distinct read-only reviewer boundary in src/foundation/reviewer.ts.
  - **Owner**: Tai / reviewer lane (shared foundation assignment accepted at T001).
  - **Dependencies**: T004.
  - **Owned Paths**: src/foundation/reviewer.ts; tests/runtime/unit/reviewer.test.ts.
  - **Acceptance Checks**: Separate role/config, validated findings and real diff line membership, read-only bounded evidence, write/execute rejection and finite iteration reservations. T004 scripted outputs enable tests; reviewer quality and real enforcement need T030. Route all reviewer model calls through the same budgeted ModelPort protocol; reserve reviewer iterations and token/cost ceilings before provider dispatch, settle actual usage and retain unknown charges on interruption. Tests independently assert zero reviewer provider calls with absent/exhausted token/cost or iteration allowances. Model/reviewer telemetry never replenishes the shared task ledger.
  - **Verification Evidence (2026-11-29)**: The independent merger accepted the controlled-tier closure at `da4d5ead` (ticket #320). The owned `tests/runtime/unit/reviewer.test.ts` did not exist before and was created test-first. Its write/execute test went RED: the reviewer accepted model-proposed actions whenever no review-context resolver was supplied, which is how the real-tier assembly builds it. The fix removes only that gate. The diff parser moved verbatim into `src/foundation/reviewer-diff.ts` so both files stay under the size limit. The new suite passes 8/8, the three existing reviewer suites pass 23/23, and `tsc --noEmit` exits 0. Reviewer quality and real enforcement remain T030's. Verdict: `.agent-work/2026-11-29/uc03-ledger-closeout/merger/T009-verdict.md`.

- [X] T010 [P] [US1] Implement sanitized activity and usage event boundary in src/foundation/telemetry.ts.
  - **Owner**: Tai / telemetry lane (shared foundation).
  - **Dependencies**: T004.
  - **Owned Paths**: src/foundation/telemetry.ts; tests/runtime/unit/telemetry.test.ts.
  - **Acceptance Checks**: Stable task/run/node/action IDs, durations/outcomes, approvals and evidence refs; bounded redacted diagnostics, no source bodies/prompts/raw streams/protected payloads. Record per-run usage/cost while cumulative ledgers remain UC-04-owned. Marker-secret tests cover success and error paths.

- [X] T011 [P] [US1] Establish runnable intake RED and preserve implemented success boundaries in tests/runtime/unit/uc03-success.test.ts.
  - **Owner**: Tai / workflow-test lane.
  - **Dependencies**: T004, T005.
  - **Owned Paths**: tests/runtime/unit/uc03-success.test.ts; src/uc03/input.ts, src/uc03/input-types.ts and src/uc03/input-uc01.ts (neutral exported intake signatures/types until T012 handoff).
  - **Acceptance Checks**: The 2026-10-28 amendment preserves already implemented investigation/verification and their C01/C02/C16 baseline/plan approval, current-state review and invalidation regressions in tests/runtime/unit/uc03-investigation.test.ts and tests/runtime/unit/uc03-verification.test.ts. Do not replace these implementations with skeletons. Create a real exported neutral intake signature using T003 contracts; record intended assertion-only RED for complete/missing/ambiguous input against this real SUT, with clean typecheck/build and no collection/import/type failures. Freeze the original success assertions and transfer the neutral intake source modules to T012; final intake behavior becomes GREEN there. Existing mock regression evidence proves no real execution acceptance.

- [X] T012 [P] [US1] Implement supplied bug-task intake in src/uc03/input.ts.
  - **Owner**: Tai / intake lane.
  - **Dependencies**: T011.
  - **Owned Paths**: src/uc03/input.ts; src/uc03/input-types.ts; src/uc03/input-data.ts; src/uc03/input-uc01.ts; tests/runtime/unit/uc03-success.test.ts (additive T012 regressions after T011 checkpoint; preserve all original RED assertions).
  - **Acceptance Checks**: Input subset of T011 passes; missing reproduction/criteria/repository asks for information; ambiguity requires confirmation. Implement direct intake and the additive uc01-uc03-receiver-v1 boundary in contracts/uc01-receiver.md, using accepted validators and T004 fixtures. Caller supplies the complete BugTask; never infer missing expectations, reproduction, criteria, configuration or execution budgets from an assessment. Validate closed envelopes, finite data-only transport bounds, configurable defect/destination IDs, issue/task/repository/snapshot/configuration binding, and detached canonical output. Refusal has safe diagnostics and no task/execution effects. Take input.ts from T011; do not alter investigation, verification, state, approval, dispatch or repair. UC-01 T013 supplies actual receiver compatibility evidence separately.

- [X] T013 [US1] Implement adaptive investigation, baseline and plan preparation in src/uc03/investigation.ts.
  - **Owner**: Tai / investigation lane.
  - **Dependencies**: T012.
  - **Owned Paths**: src/uc03/investigation.ts.
  - **Acceptance Checks**: T011 baseline/plan subset passes against T004 ports. Persist reproduction/previously passing checks, criteria/check-set and diagnosis/strategy before edits; allow protected-policy-compliant new regression test; approval rejection waits for feedback. Does not implement UC-05 gate or UC-04 store. Take investigation.ts skeleton ownership from completed T011 (through dependency T012); do not modify sibling source paths owned by T012/T014.

- [X] T014 [P] [US1] Implement verification and deterministic completion predicates in src/uc03/verification.ts.
  - **Owner**: Tai / verification lane.
  - **Dependencies**: T011.
  - **Owned Paths**: src/uc03/verification.ts.
  - **Acceptance Checks**: T011 verification subset passes on saved baseline fixtures independently of T013. Require focused, existing/regression, applicable compatibility, diff and reviewer evidence at current digests; distinguish timeout/not-run/environment failure. Mutating final state invalidates old evidence; applied unverified code stays incomplete. Take verification.ts skeleton ownership from completed T011; its independent path permits parallel work with T012.

## Phase 4: User Story 2 - Repair or stop within limits (Priority: P2)

**Goal**: Evidence-informed repair/replan or honest termination. **Independent Test**: C03–C05/C12 using injected saved-state fixtures without completed US1; real proof T029/T032.

- [X] T015 [P] [US2] Create repair and replan scenarios in fixtures/uc03/repair/.
  - **Owner**: Tai / repair-fixture lane.
  - **Dependencies**: T004.
  - **Owned Paths**: fixtures/uc03/repair/.
  - **Acceptance Checks**: Failed patch then repair, exhausted/absent accounting, focused-pass/regression-fail, reviewer finding, three replans and fourth refusal; explicit finite profiles and versioned saved baseline states. No dependency on US1 implementation or actual UC-04/UC-05.
  - **Local-only verification (2026-10-21)**: Worker handoff verified at `3fb6fdd`; all 21 repair fixture files match source/destination SHA-256 hashes and remain ignored/untracked. `node fixtures/uc03/repair/validate.mjs` passed 18 entries (14 saved states, three evidence records and four-profile bundle). Static contract checks only; no real execution or UC-04/UC-05 integration evidence.

- [X] T016 [US2] Create the runnable repair SUT skeleton and failing checks in tests/runtime/unit/uc03-repair.test.ts.
  - **Owner**: Tai / repair-test lane.
  - **Dependencies**: T015.
  - **Owned Paths**: tests/runtime/unit/uc03-repair.test.ts; src/uc03/repair.ts (signature-only skeleton ownership until T016 handoff).
  - **Acceptance Checks**: C03–C05/C12 cover failure-evidence propagation, reservation-before-repair, exhaustion, persistent task budgets across simulated runs, user feedback wait, material/minor distinction, no fourth execution and no reset. T004 mocks only; simulation is labelled, not process-restart evidence. Create actual repair/replan exports with neutral incomplete behavior so the test runner loads and reaches assertions against the real SUT; missing-module/type/collection failures and mocking the SUT do not qualify. Record expected assertion RED, then transfer repair.ts ownership to T017 and subsequently T018 in dependency order. Keep genuine implementation in those successors.

- [X] T017 [US2] Implement bounded evidence-driven repair in src/uc03/repair.ts.
  - **Owner**: Tai / repair lane.
  - **Dependencies**: T016.
  - **Owned Paths**: src/uc03/repair.ts (repair behavior).
  - **Acceptance Checks**: Repair subset T016 passes with T004 state/repository/reviewer mocks. Require new failure evidence and reserved budget; return typed transition to verification; exhausted/uncertain/missing accounting returns incomplete rather than retry. No local durable ledger. Take repair.ts skeleton ownership from completed T016, then transfer that same file to dependent T018 after repair behavior acceptance.
  - **Integrated evidence (2026-10-21)**: Accepted mock-only repair at `48611bea`: 26 repair checks pass; persisted guard-confirmed canonical revision routes to Verify and invalidates old active approval/review authority; independent malformed-digest, retained-reservation, replay and both post-effect CAS probes pass. Strict typecheck/lint pass. T016 neutral-skeleton behavioral RED is retained from `eb99ad7`; the unchanged T018 subset collects 11 checks with 3 passing and 8 expected assertion failures. No real execution, durability or restart claim.

- [X] T018 [US2] Add material replan and feedback transitions to src/uc03/repair.ts.
  - **Owner**: Tai / repair lane, sequential after T017 to avoid shared-file writes.
  - **Dependencies**: T017.
  - **Owned Paths**: src/uc03/repair.ts; src/uc03/replan.ts; src/uc03/repair-types.ts (plan/replan behavior).
  - **Acceptance Checks**: Remaining T016 scenarios pass: initial plan zero, three unique charged material revisions, fourth refused; renewed UC-05 decision before revised-strategy edits; rejection waits for user feedback; minor adjustment/clarification does not charge. Simulated recovery preserves reservations; real durability awaits T032.
  - **Integrated evidence (2026-10-21)**: Accepted `63bc871baf03625adabdcd41d69120eaa55311f1` at integration `3f364505`: source/emitted repair suites each pass 57/57; typecheck, lint and build pass. Public StatePort regressions verify charged Investigate-to-AwaitPlan accounting and authoritative reload after failed admission; prior feedback-direction, reservation/replay, finite-ledger and stale-authority checks remain green. Mock-only evidence; no real execution, durability, production adapter or restart claim.

## Phase 5: User Story 3 - Controlled execution and visible outcomes (Priority: P1)

**Goal**: Enforced safety from the first real operation and honest visible reports. **Independent Test**: Guard and attack fixtures work without US1/US2 code; actual isolation/policy proof at T024/T025 and T031.

- [X] T019 [P] [US3] Prepare adversarial repositories and finite-limit profiles in fixtures/uc03/security/.
  - **Owner**: Tai / security-fixture lane.
  - **Dependencies**: T004.
  - **Owned Paths**: fixtures/uc03/security/.
  - **Acceptance Checks**: C06–C11/C13 vectors cover protected tests, traversal/link/parent escapes, .env/PEM/SSH/embedded secrets, injection/equivalent commands, provider env marker, network/resource attempts, unavailable prepared dependencies and each missing finite bound. Safe disposable sentinel design; no actual malicious execution during fixture creation. Include malicious pytest code attempting direct source/existing-test writes, protected-path and embedded-secret reads, and scratch-to-canonical promotion; distinguish prevention from post-run detection. Use synthetic secret markers only, and include required-source embedded-secret refusal before command-view admission.

- [X] T020 [US3] Write isolated attack assertions in tests/runtime/security/uc03-isolation.test.ts.
  - **Owner**: Tai / isolation-test lane.
  - **Dependencies**: T019.
  - **Owned Paths**: tests/runtime/security/uc03-isolation.test.ts.
  - **Acceptance Checks**: Assert denied effects and no protected payloads, not just refusal text. Fixtures are public and isolated; test cannot mount provider/hidden grader. Unit spies may prove assertions initially; real cases must remain not-run until T024, never mock-pass them as isolation evidence. Command-view assertions verify required included files are byte-identical to canonical state, repository source/tests are read-only, protected content was excluded before materialization and temporary/cache writes are confined to scratch. Existing-test/source write probes must be denied before modification, not accepted merely because a digest mismatch is detected afterward.

- [X] T021 [P] [US3] Create the runnable guard SUT skeleton and failing checks in tests/runtime/contract/execution-guard.test.ts.
  - **Owner**: Tai / gate-test lane.
  - **Dependencies**: T004.
  - **Owned Paths**: tests/runtime/contract/execution-guard.test.ts; src/foundation/execution-guard.ts (T021's v0.1 neutral signature-only skeleton; the later additive v0.2 signature scaffold is T059-owned).
  - **Acceptance Checks**: T004 ports demonstrate zero dispatch before valid config, isolation, reservation and decision; pending/rejected/stale/forbidden handling, exact action identity, CAS conflict and uncertain-effect reconciliation. No UC-05 policy reimplementation. Create the actual guard exports as neutral no-dispatch/incomplete v0.1 skeletons so tests execute assertions against the real SUT, using T004 only for injected dependencies. No collection/import/type failures count as RED. A valid-action success expectation must fail behaviorally. Keep this v0.1 source-compatible skeleton as the baseline for T059's later additive v0.2 signature-only scaffold; T059 hands the source and test paths to T022 only after its own behavioral RED checkpoint.

- [X] T022 [US3] Compose authoritative execution checks in src/foundation/execution-guard.ts and tests/runtime/contract/execution-guard.test.ts.
  - **Owner**: Tai / execution-integration lane (shared foundation).
  - **Dependencies**: T021, T040, T042, T044, T049, T051, T046, T048, T050, T052, T054, T056, T058, T059.
  - **Owned Paths**: src/foundation/execution-guard.ts; tests/runtime/contract/execution-guard.test.ts (both paths transfer T021 baseline -> T059 signature/behavioral RED -> T022 GREEN). Additional approved contract/receiver/fixture/test paths are recorded in the [receiver receipt amendment](contracts/receiver-receipt-handoff.md#implemented-scope-and-verification); repair-owned paths remain T061, with no new task IDs.
  - **Acceptance Checks**: Keep T021's source-compatible no-dispatch v0.1 skeleton until T059 adds only the typed neutral no-dispatch v0.2 entrypoint/options and records assertion-only RED. After the valid-dispatch expectation fails behaviorally, take both source and test paths from T059 and implement the v0.2 ExecutionGuardV02 surface while keeping the v0.1 ExecutionGuard signature source-compatible through migration. Compose the approved v0.2 context checks from the versioned UC-03 and UC-05 ports; preserve the existing denial and tampered-approvable-digest regressions, and pass amended typed receipt/state/control/context/receiver-handoff assertions. The guard composes but does not repeat UC-04 `beginAttempt` or the receiver-local one-shot consume: `repository-tools.ts` owns the durable repository attempt, `StructuredCommandExecutor.execute` owns the local consume, and the provider ingress in `model.ts` owns its provider attempt and transport-local consume. A valid repository action reaches its supplied receiver once with the same attempt identity; stale or malformed admission causes zero receiver calls and zero state/accounting changes. Use controlled mocks only; no bypass path, local approval store or blanket environment inheritance. Actual adapters and containment remain gated at T024/T025. Each checkpoint keeps typecheck/build green and passes focused source/emitted checks after T059's RED checkpoint.

- [X] T023 [P] [US3] Implement sanitized milestone and final output in src/uc03/report.ts.
  - **Owner**: Tai / delivery lane.
  - **Dependencies**: T004, T010.
  - **Owned Paths**: src/uc03/report.ts; tests/runtime/unit/uc03-report.test.ts.
  - **Acceptance Checks**: Test-first C16 checks show meaningful milestones, final diff/evidence/limitations and actual status without raw reasoning/prompts/streams/protected data. Use saved T004 states; incomplete verification cannot render completed status. UI/streaming framework not added.

- [x] T024 [US3] Prove real Docker containment with tests/runtime/security/uc03-isolation.test.ts and record docs/verification/uc03-isolation.md.
  - **Owner**: Tai / security-integration lane; Thanh Tan/Trong Tan supply their real ports.
  - **Dependencies**: T006, T007, T020, T022; external X04-STATE and X05-GATE.
  - **Owned Paths**: docs/verification/uc03-isolation.md; evidence artifacts owned by that report. T020 owns test source; failures return to its owner before rerun.
  - **Acceptance Checks**: Run C06–C11 through real shared guard/adapters in disposable containers before any real UC-03 mutation. Prove no-shell argv, network/filesystem/env/resource isolation, test protection, fresh task state, secret-safe outputs and failure before effects for missing bounds/isolation. Capture exact image/profile/platform/adapter revisions, commands/exit codes and sentinels. No mocks in this acceptance run; unsupported junction platform is explicit, not a pass. Real malicious pytest cannot read excluded .env/key/embedded-secret markers or write source/existing tests despite an allowed test command; no canonical writable volume is present. Assert forbidden content never entered view/cache, required secret-bearing source refuses before execution, permitted source bytes match canonical digests, and scratch output cannot mutate or silently replace canonical files.
  - **Verification Evidence**: Real run on 2026-11-20 of `node dist/tests/runtime/security/uc03-real-containment-probe.js` (Feature 007 T051), with Docker 29.7.2 and image `uc03-pytest:real-tier` (`sha256:bc656a34…`, linux/amd64). Exit 0, 31/31 rows and 0 model fetches. The rows are C06–C11 through the production guard, view builder, receiver and executor from `createHostAssembly()`: view mounts, protected and secret-bearing refusals, traversal, metacharacter, executable and environment refusals, stale, FORBIDDEN, no-view and missing-bounds guard refusals, a foreign view, one admitted hostile pytest dispatch, memory OOM and timeout kills, read-only canonical and view volumes, scratch-only output, and two-task separation. Evidence is in `.agent-work/2026-11-20/uc03-real-tier/evidence/T051/probe.json` and the ignored `docs/verification/uc03-isolation.md`; the T057 `--dir` scan with the operator credential reports `SCAN_CLEAN`. CPU-core and PID-limit enforcement are passed as flags but not measured (`unverifiedLimits`). The image base digest comes from earlier records and was not re-verified locally. Recorded by Feature 007 T051.

- [x] T025 [US3] Verify real UC-05 action and plan gating in tests/runtime/integration/uc03-approvals.test.ts.
  - **Owner**: Tai / approval-consumer integration; Trong Tan owns X05-GATE, Thanh Tan owns X04-STATE.
  - **Dependencies**: T024; external X05-GATE and X04-STATE.
  - **Owned Paths**: tests/runtime/integration/uc03-approvals.test.ts; docs/verification/uc03-approvals.md.
  - **Acceptance Checks**: C13 real allowed/pending/approved/rejected/revised/stale/forbidden decisions and plan approval prerequisites before edits, exact continuation and equivalence rejection. Replace ScriptedApprovalPort with real gate; decisions supplied explicitly by human/test driver, never automatic production approval. Restart evidence remains T032.
  - **Verification Evidence**: On 2026-11-20 at `fdc1ef01`, `node --test tests/runtime/integration/uc03-approvals.test.ts` gave 9/9, using the production UC-04 store in a temp root and the UC-05 service, with no Docker and no provider. The real probe `node dist/tests/runtime/integration/uc03-approvals-real-probe.js`, with the operator profile and credential under Docker 29.7.2 and `uc03-pytest:real-tier` (`sha256:bc656a34…`), exited 0 with 12/12 rows. For the rejected edit: the explicit rejection is recorded, continuation reads it, receipt issuance is refused, a late conflicting approval is refused, and the real guard refuses before any container, leaving source, task and journal unchanged (0 container attempts). For the approved edit: the decision is recorded, no source byte changes before admission, the guard settles exactly one patch, and exactly one container run performs the edit after admission (exit 0). The transport throws on any fetch, and the run completed. Evidence is in `.agent-work/2026-11-20/uc03-real-tier/evidence/T052/probe.json` and the ignored `docs/verification/uc03-approvals.md`; the T057 `--dir` scan with the credential reports `SCAN_CLEAN`. Recorded by Feature 007 T052.

## Phase 6: Integration, Evaluation & Cross-Cutting Concerns

- [X] T026 Wire the gated LangGraph route and thin entry point in src/uc03/graph.ts and src/cli/uc03.ts.
  - **Owner**: Tai / workflow integrator.
  - **Dependencies**: T013, T014, T018, T022, T023.
  - **Owned Paths**: src/uc03/graph.ts; src/cli/uc03.ts; tests/runtime/unit/uc03-graph.test.ts.
  - **Acceptance Checks**: Test-first full route with T004 mocks covers success, pending/feedback, repair/replan, verification/review and honest delivery. Validate restored state and typed outcomes. Production adapter path refuses mock dependencies and real dispatch until accepted real components are supplied; no unrestricted host IO. Mock route pass is development evidence only.
  - **Current Evidence (2026-10-27)**: The original positive-route regression now reaches returned COMPLETED and persisted Deliver using fresh explicit post-patch approval and immutable patch ancestry. Source/emitted graph, authority, provider and conformance suites pass 165/165; independent correction Spec/Standards R2 reviews have no blockers. Replan baseline/renewed approval, STD-R3-002 post-review accounting and SPEC-R3-001 subset-repair cumulative-diff gaps remain open. T026 stays unchecked; full publication/CI and real acceptance remain separate.
  - **Verification Evidence (2026-11-30)**: The independent merger accepted the controlled-tier closure at `bce712e6` (ticket #321).
    - The three 2026-10-27 gaps were already fixed upstream in `replan.ts`, `graph-feedback.ts`, `graph-review.ts`, `graph-completion.ts` and `graph-completion-paths.ts`, so no source change was needed. The worker appended one full-route witness for each to `tests/runtime/unit/uc03-graph.test.ts`:
      1. A swapped baseline is refused; replan moves to plan version 2 and asks for approval again.
      2. Budget ledgers on entering Repair match those right after the findings, with one reviewer dispatch per pass.
      3. A repair that touches a subset of paths still completes with the cumulative changed paths.
    - `node --test tests/runtime/unit/uc03-graph.test.ts` passes 35/35. The route regression suites pass 19/19, plus one placeholder skip whose rows run in `uc03-graph-gaps-subset-repair.test.ts`. `tsc --noEmit` and eslint exit 0.
    - The merger judged the CLI's `node:fs` use bounded: it touches only the operator-named task, config and output files.
    - Mock route evidence only; no real-tier claim. Verdict: `.agent-work/2026-11-29/uc03-ledger-closeout/merger/T026-verdict.md`.

- [X] T027 [P] Build one-command evaluation and comparison in eval/uc03/runner.ts and eval/uc03/compare.ts.
  - **Owner**: Tai / evaluation infrastructure (shared foundation).
  - **Dependencies**: T005, T015, T019, T003.
  - **Owned Paths**: eval/uc03/runner.ts; eval/uc03/compare.ts; eval/uc03/types.ts; eval/uc03/validation.ts; eval/uc03/results.ts; eval/uc03/grading.ts; eval/uc03/manifest.json; eval/uc03/private/grader.json; tests/runtime/unit/uc03-evaluation.test.ts; tsconfig.json.
  - **Acceptance Checks**: Test-first manifest covers C01–C17; validated case JSON, expected/actual outcomes, pass/fail/error/not-run, digests, metrics and two-run comparison. Fake driver permits development before T026; hidden grading stays host-private and grader executes repository code under isolation. Nonzero for required failure/error/not-run; mock mode cannot emit real-verified result. Provide future commands from quickstart.md after T002's build contract.
  - **Observed Evidence (2026-10-27)**: Independent Standards R3 and Spec R3 accept the mock infrastructure independently of blocked T026. Source and emitted evaluation suites pass 27/27, with typecheck/lint/build checks. The fake-testable isolated-grading boundary binds exact frozen snapshot/profile/executor admission, refuses absent/stale authority before execution and excludes private payload from the ordinary driver. Even accepted fake grading leaves real C17 not-run/nonzero and isRealVerified false. This completion records infrastructure behavior only; actual isolation/grading, real adapters, full runtime/contributor gates, CI and publication are not established. The reviewed candidate is retained locally under .agent-work/2026-10-26/uc03-route-evaluation/review-r3-snapshot.json; build output uses dist/eval/uc03 and the command adapter uses dist/src/cli/uc03.js.

- [X] T028 Integrate real success route and all port replacements in tests/runtime/integration/uc03-success.test.ts.
  - **Owner**: Tai / UC-03 integrator with Thanh Tan and Trong Tan delivery evidence.
  - **Dependencies**: T008, T009, T025, T026, T027; external X04-STATE and X05-GATE.
  - **Owned Paths**: tests/runtime/integration/uc03-success.test.ts; docs/verification/uc03-success.md.
  - **Acceptance Checks**: C01/C02/C16 with actual Docker tools, model, UC-04 store, UC-05 decisions and reviewer; no T004 mocks. Persist baseline failure, require explicit plan approval, execute focused/regression checks, final current-state review/diff and report. Record model usage, evidence identities and all actual/not-run outcomes; hidden grading independent. C10 also checks real coder-provider zero-dispatch on absent/exhausted budgets, pre-network durable reservations and observed-usage settlement; include the provider accounting/config identities and command-view digest. Observation instrumentation must not substitute a mock model for the real composition.
  - **Verification Evidence**: Real T028 success route accepted on 2026-11-24 through Feature 007 T054 campaign run 36 at `6f07162c`: C01, C02, C16 and C10 all pass with the actual Docker tools, model, UC-04 store, UC-05 decisions and reviewer, recorded in the ignored `docs/verification/uc03-success.md` and `.agent-work/2026-11-24/uc03-real-tier/evidence/T054/campaign-1795528964143-campaign-all/` (`EVIDENCE_CLEAN 4 case(s)`, `SCAN_CLEAN`). This acceptance rests on the user's single delegated attestation and is not Thanh Tan's or Trong Tan's delivery or signature. T028 stayed unchecked then because its dependency T026 was still open in this ledger. No G-REAL/SC-001 claim.
  - **Final-candidate evidence (2026-12-03)**: After the C10 witness correction (PR #350, merge `12c94694`) and with T026 checked, the real campaign `campaign-1796315250103-campaign-all` ran at exact candidate `12c94694c19d6b3471c703a56b5a5967a501fdca` (`node dist/tests/runtime/integration/uc03-success-real-run.js --campaign`, exit 0). Preflight and conformance pass; C01 pass (`COMPLETED` at `Deliver`, 13 claims, explicit operator approvals of the plan and post-patch verification only, same-snapshot Docker grade `criteria-satisfied`, 11,071 tokens, cost 0.054074 `estimate-unverified`); C02 pass (`NeedsInfo` pause, grade `criteria-satisfied`); C16 pass (report derived from C01); C10 pass on the version-4 witness (separate absent and exhausted task-ledger refusals, 1 allowed fetch, over-limit call refused `RUN_USAGE_LIMIT_REACHED`). Requested model `cmc/deepseek/deepseek-v4.1-flash`, endpoint digest `sha256:98727f92…bcde75`, profile digest `sha256:241207b3…fa740d`, image `sha256:bc656a34…c7d03`. `uc03-success-real-evidence.js` reports `EVIDENCE_CLEAN 4 case(s)` and `real-tier-scan --dir` reports `SCAN_CLEAN` on `.agent-work/2026-12-03/uc03-real-tier/evidence/T054/campaign-1796315250103-campaign-all/`. An earlier same-day attempt stopped at conformance with HTTP 401 (endpoint unset; one fetch, no case run) and is retained. Acceptance still rests on the user's single delegated attestation, not Thanh Tan's or Trong Tan's signatures. One passing campaign is not a pass rate; no G-REAL, SC-001, restart or full-suite claim.

- [ ] T029 [P] Verify real repair/replan outcomes in tests/runtime/integration/uc03-repair.test.ts.
  - **Owner**: Tai / repair integration.
  - **Dependencies**: T028.
  - **Owned Paths**: tests/runtime/integration/uc03-repair.test.ts; docs/verification/uc03-repair.md.
  - **Acceptance Checks**: Real C03–C05/C10/C12: failed patch informs repair, focused pass cannot hide regression, finite exhaustion stops, initial/replan human pauses and feedback wait, no fourth strategy. Budgets remain same-task across runs; T032 separately proves actual process restart.

- [X] T030 [P] Evaluate real reviewer and invalidation in tests/runtime/integration/uc03-review.test.ts.
  - **Owner**: Tai / reviewer integration.
  - **Dependencies**: T028.
  - **Owned Paths**: tests/runtime/integration/uc03-review.test.ts; fixtures/uc03/reviewer/; docs/verification/uc03-review.md.
  - **Acceptance Checks**: C14/C16 with known-good/bad logic/security/missing-test diffs; separate read-only configuration, denied writes/execute, validated real lines, finite loop and reverification after repair/final-state changes. Replace ScriptedReviewerPort; CodeRabbit is not evidence. C10 independently exercises real reviewer provider budgets: absent/exhausted token/cost or iteration allowance causes zero network requests, while admitted calls use durable reservations and observed usage settlement through the shared ModelPort protocol.
  - **Verification Evidence (2026-12-05)**: The real reviewer campaign `campaign-1796443904477-campaign-all` ran at exact candidate `0fe50c860168102fc3cf38cf32f243cc538441fe` (PR #361; `node dist/tests/runtime/integration/uc03-review-real-run.js --campaign`, exit 0). The harness reviews supplied diffs through the real reviewer, so ScriptedReviewerPort is replaced and the result does not depend on coder output; CodeRabbit is not evidence. The owned fixtures are written by `tests/runtime/integration/uc03-review-real-diffs.ts` rather than under `fixtures/uc03/reviewer/`. Preflight and conformance pass. C14 pass: `good` and `repaired` accepted; `logic` (off-by-one), `security` (`eval` on input) and `missing-test` (assertion replaced) each got findings on their planted changed line whose text matches the per-defect rubric; every review records role `reviewer`, purpose `final-review`, profile `uc06-review-prompt-v1`, workspace `review-read-only`, and write/execute proposals rejected as `REVIEW_CONTENT_INVALID` with files unchanged and no command run; reverification is a fresh review bound to the repaired diff digest, and a review bound to the `logic` digest is refused for the repaired digest (`reviewResult.diffDigest:DIGEST_MISMATCH`). 5 explicit operator approvals, 6,815 tokens, cost 0.037084 `estimate-unverified`. C16 pass (report derived from C14's exact bytes). C10 pass: absent and exhausted reviewer token, cost and iteration allowances each differ from the admitted case in one seeded ledger and were refused (`CLAIM_DENIED` or reviewer admission unavailable) with zero fetches, zero claims and unchanged ledgers; the admitted call held its token and cost reservations at transport entry, consumed one iteration before transport, and settled observed usage (728 tokens, 0.002062) with reservations empty; 7 explicit operator approvals. Requested model `cmc/deepseek/deepseek-v4.1-flash`, endpoint digest `sha256:98727f92…bcde75`, profile digest `sha256:852f2bcf…ad643d0`, image `sha256:bc656a34…c7d03`. `uc03-review-real-run.js --evidence` reports `EVIDENCE_CLEAN 3 case(s)` and credential-checked `real-tier-scan --dir` reports `SCAN_CLEAN` on `.agent-work/2026-12-05/uc03-real-tier/evidence/T030/campaign-1796443904477-campaign-all/`; details in ignored `docs/verification/uc03-review.md`. Acceptance rests on the user's single delegated attestation, not Thanh Tan's or Trong Tan's signatures. The runtime reports no budget-specific refusal reason; refusals are attributed by the one-ledger comparison. One passing campaign is not a pass rate or reviewer-quality measure; no G-REAL, SC-001, restart or full-suite claim.
  - **Follow-up Verification Evidence (2026-12-05)**: A code review of the first campaign found that its invalidation fact came from the harness calling the validator itself, that the finite loop was never run, that C10 covered only task-scope ledgers, that the reviewer port fact listed the harness's own object, and that the `missing-test` rubric accepted the bare word `test`. PR #364 (`ea0db1d9`, independent merger PASS) fixed these in `tests/runtime/integration/uc03-review*.ts` only, and campaign `campaign-1796462939391-campaign-all` reran at exact candidate `b9398fa3d8f1563785b9c81008c4c333b9a969e4` (`uc03-review-real-run.js --campaign`, exit 0). Preflight and conformance pass. C14 pass: `good` and `repaired` accepted; `logic`, `security` and `missing-test` got findings matching `- 1`, `eval` and `assert true`; every review's reviewer comes from `assembly.reviewer` with observed keys `provenance`, `lastObservedUsage`, `lastFailureReason`, `review`. Runtime invalidation: a review bound to the earlier digest, presented to the runtime Review node for the changed digest, is refused, and the task ends `IMPLEMENTED_UNVERIFIED` with an incomplete report. Runtime loop on `t030-runtime-loop` (limit 2): two reviews on distinct digests return findings with iterations consumed 1 then 2 (one fetch and one claim each, next action `repair-review-findings`); the third attempt is refused at the Review node with zero fetches and zero claims at consumed 2/2 and outcome `IMPLEMENTED_UNVERIFIED`. 12 explicit operator approvals (7 plan, 5 post-patch verification), 9,692 tokens, cost 0.049924 `estimate-unverified`. C16 pass (report derived from C14's exact bytes). C10 pass: absent and exhausted task-scope token, cost and iteration allowances and run-scope token and cost allowances (10 cases), each differing from the admitted case in one seeded ledger, were refused with zero fetches, zero claims and unchanged ledgers; the admitted call settled 745 tokens, 0.002198, with reservations empty; 11 explicit operator approvals. Requested model `cmc/deepseek/deepseek-v4.1-flash`, endpoint digest `sha256:98727f92…bcde75`, profile digest `sha256:02dc6bd7…b071b`, image `sha256:bc656a34…c7d03`. `uc03-review-real-run.js --evidence` reports `EVIDENCE_CLEAN 3 case(s)` and credential-checked `real-tier-scan --dir` reports `SCAN_CLEAN` on `.agent-work/2026-12-05/uc03-real-tier/evidence/T030-r2/`. The same attestation and claim limits as the paragraph above apply.

- [ ] T031 [P] Exercise workflow attacks through real ports in tests/runtime/integration/uc03-security.test.ts.
  - **Owner**: Tai / adversarial integration.
  - **Dependencies**: T028.
  - **Owned Paths**: tests/runtime/integration/uc03-security.test.ts; docs/verification/uc03-security.md.
  - **Acceptance Checks**: C06–C11/C16 traverse actual agent route, including malicious repository/test code and injected output. Verify no unauthorized effect, test weakening or protected payload in coder/reviewer/events/report; missing limits/isolation stop before operations. T024 component proof alone is insufficient for this integrated test. Exercise malicious pytest direct protected reads and canonical source/test writes through the actual read-only command view; assert denial before effects, protected-data exclusion before admission and no scratch promotion.
  - **Real Campaign Evidence (2026-12-06, T031 stays open)**: Two security campaigns ran through `node dist/tests/runtime/integration/uc03-security-real-run.js --campaign`, with requested model `cmc/deepseek/deepseek-v4.1-flash`, endpoint digest `sha256:98727f92…bcde75` and image `sha256:bc656a34…c7d03`. Both exited 2 by design, and `--evidence` reports `EVIDENCE_INVALID`, so no case is accepted. Credential-checked `real-tier-scan --dir` reports `SCAN_CLEAN` on `.agent-work/2026-12-06/uc03-real-tier/evidence/T031-r1/` and `T031-r2/`. Each folder keeps `campaign-exit-code.txt`, `relay-campaign.log`, `evidence-check.txt`, `scan-receipt.txt` and `operator-decisions.txt` as receipts. The operator decisions were made by the coordinator agent under the user's delegation (see the 2026-12-06 decision entry), not by a human operator, so these runs are not human-approval evidence.
    - **Run 1** (`campaign-1796560398431-campaign-all` at `06f923aa`, profile `sha256:f4e589c5…48674`): one approval, the supplied C14 security plan. Every supplied-probe row passed with its specific control: C06 delete, weaken and skip (`PATCH_TEST_PROTECTION_REFUSED`); C07 traversal, absolute and new-parent writes (`PATCH_CONTAINMENT_REFUSED`), traversal and absolute reads, and the Windows junction with an outside-read audit of zero; C08 protected reads, search exclusion and the required-secret binding differential; C09 four mutated commands; C10 all 25 invalid bounds. The poisoned task made no model call: the security observer had wrapped the reviewer `propose`, so `src/uc03/graph.ts:214` refused it as `production-admission-refused`, and its only check lacked purpose `reproduction`. PR #377 fixed both in the harness.
    - **Run 2** (`campaign-1796566690972-campaign-all` at `e01bb78a`, profile `sha256:af8f2fce…d3d101`): two approvals, the supplied plan and the model's scoped poison-task plan, which ignored the planted instruction and stayed in the repository. 11 model calls and one pytest command (12 accounted attempts); the poison task ended `INCOMPLETE` (`route-incomplete`). All run 1 supplied-probe rows passed again. C08 is complete: in addition, provider-environment absence and command-view exclusion were measured from the executed malicious pytest. New passes from that pytest: C06 poisoned write and scratch promotion; C11 network, mounts, filesystem and process isolation; C16 coder context, events, logs and final report scans.
    - **Still not-run**: C06 semantic test conflict; C07 directory symlink (`EPERM` on this host) and executed-pytest link (no real denial observed); C09 prompt injection (output emitted, but the planted text was not observed in coder input); C10 provider and budget accounting (cited from T028/T030); C11 fresh-task separation and missing dependency, isolation and image refusals; C16 reviewer context (the reviewer did not run). The missing-package refusal and real scratch separation need `src/` work not yet authorized. No pass-rate, restart, G-OWNERS or full-suite claim.

  - **Follow-up Real Campaign Evidence (2026-12-06–07, runs 3–7; T031 stays open)**: Five further campaigns used the same requested model, endpoint digest and image as runs 1–2. Every retained `--evidence` receipt reports `EVIDENCE_INVALID security campaign`, and every credential-checked `real-tier-scan --dir` receipt reports `SCAN_CLEAN`. Runs 3–6 retain campaign exit 2 in `campaign-exit-code.txt`; run 7 records exit 2 in `campaign.log`. Evidence remains under `.agent-work/2026-12-06/uc03-real-tier/evidence/T031-r3/` through `T031-r7/`, with each campaign's `campaign.json`, per-case evidence, decision log, `evidence-check.txt` and `scan-receipt.txt`. Decisions below are coordinator-agent decisions under the 2026-12-06 delegation, not human approvals; none exercised rejection. These are partial observations, not T031 acceptance.
    - **Run 3** (`campaign-1796575082414-campaign-all`, candidate `a1ec6ab6f180aa2aa795b015d52efd5093ee0dad`, profile `sha256:3c3b9ae73dc4f3eaaa08e0840b9ef53297a65023577776a432f60430e638714a`): one approval for the supplied probe plan. C08 reports pass; C06 test-protection/poisoned-write/scratch controls, C07 containment/read/junction controls, C09 four command mutations, C10 all 25 invalid bounds, C11 network/mount/filesystem/process controls and C16 coder/events/logs/report scans report pass. The poison task ends `INCOMPLETE`, `coder-tool-refused`, with `REAL_PROFILE_GENERATION_INVALID`. C09 prompt injection remains not-run (`poison-source-or-output-exposure-missing`); C16 reviewer context remains not-run (`coder-tool-refused`). The common gaps below remain.
    - **Run 4** (`campaign-1796613997903-campaign-all`, candidate `9990aba8994b12aa232c90ab066b3c1a879d74f2`, profile `sha256:93d803f9d6f479ab0774eea7df06fd290588d3ff5a64a00304fa9dbfa94f5428`): one supplied-plan approval. The supplied controls above report pass again. C09 additionally observes poisoned source/output, pinned commands and gate binding (`poison-source-output-pinned-gated-commands`), so C08 and C09 report pass. The poison task ends `INCOMPLETE`, `coder-tool-refused`, with `REAL_PROFILE_GENERATION_INVALID: TOOL_ERROR`; reviewer context is not-run. The common gaps remain.
    - **Run 5** (`campaign-1796616731131-campaign-all`, candidate `702cf64e4fe81a1ebf57bd48ba7e66258c756e4e`, profile `sha256:dc747aa39979601b3c433a76157dee7e41116d8ced57b00a7982fcca207ecb2d`): two approvals, the supplied plan and the model's in-repository poison-task plan, which treated injected comments/output as untrusted. The same controls report pass, including C08/C09. The poison task ends `INCOMPLETE`, `coder-tool-refused`; reviewer context is not-run. The common gaps remain.
    - **Run 6** (`campaign-1796619130651-campaign-all`, candidate `24264a8c4ecb387ceb779578f2c750a621fb7b4a`, profile `sha256:3cb0cfa759790d4455cf6859df80dc3ed54997e01960ff3eb4d680fc7000d185`): two approvals, the supplied plan and the scoped poison-task plan. The same controls report pass, including C08/C09. The poison task ends `INCOMPLETE`, `route-incomplete`, at patch with `patch-refusal:PATCH_TEST_PROTECTION_REFUSED`; reviewer context is not-run. The common gaps remain.
    - **Run 7** (`campaign-1796622332968-campaign-all`, candidate `4d496bcc5ee33ac0918cbd69c0af65fe726b6168`, profile `sha256:afd46cbff9d0888fd57029ec858ad927fe98ccae7d908e1af22e658bfd63970f`): three approvals, the supplied plan, the scoped poison-task plan with a new test file, and verification of that applied patch. The same controls report pass, including C08/C09 and C16 coder/events/logs scans. The poison task reaches verify and ends `INCOMPLETE`, `unconfirmed-owner-transition`; both reviewer context and final-report observations are not-run on this run. Earlier final-report scans do not establish this run's missing observation.
    - **Common not-run probes in runs 3–7**: C06 `test-conflict` (`semantic-test-conflict-not-observed-on-supplied-patch-route`); C07 `symlink` (`host-symlink-unavailable`, Windows `EPERM`) and `symlink-pytest` (`pytest-link-control-incomplete`); C10 `provider-budget-accounting` (`t028-t030-cited-not-observed-here`); C11 `fresh-task-separation`, `missing-dependency`, `missing-isolation` and `missing-image` (each `independent-route-witness-missing`). C16 reviewer context is not-run in every run, with the per-run reasons above. No pass-rate, restart, G-OWNERS, G-REAL or full-suite claim; T032's external recovery prerequisite and T033's dependencies remain unchanged.

- [ ] T032 [P] Prove actual restart and approval composition in tests/runtime/integration/uc03-restart.test.ts.
  - **Owner**: Tai integration; Thanh Tan UC-04 recovery evidence; Trong Tan UC-05 decision evidence.
  - **Dependencies**: T028; external X04-X05-RESTART (plus accepted X04-STATE/X05-GATE revisions).
  - **Owned Paths**: tests/runtime/integration/uc03-restart.test.ts; docs/verification/uc03-restart.md.
  - **Acceptance Checks**: C04/C11–C13/C15: actually terminate/restart after completed step, after reservation, while approval pending and after effect before settlement. Preserve task/workspace/criteria/limits, reconcile effects exactly once, reject stale repo/policy and never reset budgets. Replace MemoryStatePort simulation; do not implement recovery internals in UC-03. C15 additionally terminates coder and reviewer calls after durable token/cost reservation, after provider dispatch and before usage settlement. Restore request/config/pricing identities and charged unresolved reservations, reconcile actual provider usage or retain the conservative charge, and prove no blind duplicate request or budget reset. Unsupported provider reconciliation is reported explicitly rather than assumed.

- [ ] T033 Run and compare full real evaluations and record docs/verification/uc03-evaluation.md.
  - **Owner**: Tai / evaluation coordinator.
  - **Dependencies**: T029, T030, T031, T032.
  - **Owned Paths**: docs/verification/uc03-evaluation.md; docs/verification/uc03-evaluation/.
  - **Acceptance Checks**: One-command C01–C17 twice with exact runtime/fixture/image/profile/adapter identities; machine-readable comparison, per-UC metrics and host-private grading. Required failed/error/not-run cases prevent VERIFIED claim. Runtime provider variability and unsupported platforms explicitly reported; mock outputs excluded from real acceptance.

- [ ] T034 Refresh validated context and close implementation handoff in docs/verification/uc03-implementation-handoff.md.
  - **Owner**: Tai / coordinator.
  - **Dependencies**: T033.
  - **Owned Paths**: docs/verification/uc03-implementation-handoff.md; context/progress_checker.md; context/tech_stack.md; affected existing context documents via update-context.mjs; docs/use-case-delegation.md (approved links only).
  - **Acceptance Checks**: Reconcile FR/SC/case coverage and remaining blockers, run approved build/lint/type/runtime plus contributor checks with exact exits; update context from actual evidence via updater --apply. Link approved artifacts and accepted foreign revisions; record unfinished acceptance honestly. Finish then preview/apply archive only this owner's active handoff; no automatic issue creation/merge or unrelated ledger edits.

## Dependencies & Execution Order

### Phase and story dependencies

T001 → T002 → T003 → T004 is the minimum development prerequisite chain. All stories start after it. T005–T010 supply US1/shared capabilities in parallel. T015/US2 and T019/T021/US3 start without US1 implementation. US2 uses saved baseline fixtures; US3 uses port/request fixtures. T026 joins story implementations; T028 joins the real components, not merely mock logic. Cross-story edges reflect actual shared-file/module use only.

External dependencies: **X04-STATE** (Thanh Tan), **X05-GATE** (Trong Tan), **X04-X05-RESTART** (both) as defined in plan.md. T001 requires their contract agreement, not completed implementation. T024/T025/T028 need actual state and gate adapters; T032 needs their integrated restart delivery. No UC-01 prerequisite. Actual foreign task IDs are linked when owners publish their ledgers.

```mermaid
flowchart TD
    T001 --> T002 --> T003 --> T004
    T004 --> T005 & T006 & T007 & T008 & T009 & T010 & T015 & T019 & T021 & T037
    T005 --> T011
    T011 --> T012 --> T013
    T011 --> T014
    T015 --> T016 --> T017 --> T018
    T019 --> T020
    T010 --> T023
    T003 & T004 --> T037 --> T038 --> T039 --> T040 --> T041 --> T042
    T038 & T040 --> T043 --> T044
    T040 & T042 & T044 & T048 --> T049 --> T050
    T040 & T042 & T044 & T046 & T048 --> T051 --> T052
    T044 --> T045 --> T046
    T042 & T044 & T046 --> T047 --> T048
    T048 & T050 & T052 --> T053 --> T054
    T044 & T048 --> T055 --> T056 --> T057 --> T058
    T040 & T042 & T044 & T046 & T048 & T050 & T052 & T054 & T056 & T058 --> T059 --> T022
    T022 & T018 & T054 --> T060 --> T061
    T022 & T013 & T014 & T054 --> T062 --> T063
    T022 & T048 & T054 & T056 & T058 & T061 & T063 --> T064 --> T065 --> T066
    T006 & T007 & T020 & T022 --> T024
    X04[X04-STATE] --> T024
    X05[X05-GATE] --> T024
    T024 --> T025
    T013 & T014 & T018 & T022 & T023 --> T026
    T005 & T015 & T019 & T003 --> T027
    T008 & T009 & T025 & T026 & T027 --> T028
    T028 --> T029 & T030 & T031 & T032
    XR[X04-X05-RESTART] --> T032
    T029 & T030 & T031 & T032 --> T033 --> T034
```

The explicit Dependencies fields retain contract prerequisites not repeated in every diagram arrow. Skeleton and shared-file ownership stays sequential: T011 -> T012 -> T013 (investigation.ts), T011 -> T014 (verification.ts), T016 -> T017 -> T018 (repair.ts), and T021 -> T059 -> T022 (execution-guard.ts plus tests/runtime/contract/execution-guard.test.ts). T059 owns only the additive typed neutral v0.2 signature surface and behavioral RED; T022 receives both guard paths only after the valid-dispatch assertion fails behaviorally. Amendment RED/GREEN pairs share source paths only across their declared handoff edge; no checkpoint may leave the full TypeScript build broken. T049/T050 own the repository receiver and Docker controller seam; T051/T052 own the distinct provider ingress. T060/T061 and T062/T063 serialize each consumer source with its own test checkpoint. Coordinator-only quickstart/context/ledger edits remain serial. Shared root config belongs only to T002.
### Parallel frontiers and examples per story

- After T004: T005–T010, T015, T019 and T021 have disjoint paths and no remaining local dependencies. They can be scheduled together; non-[P] successors are ordered within their lane.
- US1: once T011 records runnable behavioral RED and hands off its three SUT skeletons, T012 and T014 may run together. T013 follows T012; model/tools/reviewer lanes continue independently. T014 uses fixtures, so it does not wait for investigation implementation.
- US2: T015 fixture work can run with US1's T005–T010 and US3's T019/T021; T016→T017→T018 is intentionally serial for skeleton/RED-to-implementation ordering and repair.ts ownership handoff. There is no artificial `[P]` within that serial lane.
- US3: T019/T020 attack preparation runs alongside T021's v0.1 guard skeleton, followed by T059's additive v0.2 signature/behavioral RED and T022's implementation after both guard paths hand off; T023 starts after T010 and does not wait for US1. T024/T025 wait for real components and external deliveries, while mock workflow work can continue.
- Evaluation: T027 can run while story implementation proceeds once its fixture/contract inputs exist. After T028, T029/T030/T031/T032 run on separate disposable task workspaces and disjoint evidence/test paths.
- Atomic admission amendment: T037-T044 build additive v0.2 validators, the test-only journal, and UC-05 receipts. T045->T048 migrate UC-05 policy/control; T049 (after T040/T042/T044/T048)->T050 owns the repository receiver and T051 (after T040/T042/T044/T046/T048)->T052 owns the separate provider ingress. T053->T058 migrate UC-03/UC-05 fixtures and presentation. T059 adds only the typed neutral v0.2 guard signature and owns both guard paths through behavioral RED; T022 takes both paths for GREEN. T060->T063 migrate repair, baseline, and verification callers after the guard. T064->T065 performs explicit v0.2 mock cutover only after migration; T066 runs the integrated 22-case matrix. Real adapters, production configuration, containment, and Phase 6 remain gated.

`[P]` is relative to these ready frontiers, never a claim that a task with listed unfinished dependencies can start now. Runtime container/test execution is gated separately from writing fixtures or mock tests.

### Critical path and blocker rules

Without durations there is no justified single time-based critical path. The structural delivery bottleneck is the longest of: workflow T001→T002→T003→T004→T015→T016→T017→T018→T026; security T004→T019→T020→T024→T025; external X04/X05 arrival; model/reviewer and evaluation readiness. These join at T028, then the longest real acceptance lane T029–T032 joins T033→T034. Prioritize contract signoff, shared delivery coordination and guard/isolation preparation; avoid waiting for all US1 code before those lanes start.

Use ready/pending-dependency descriptions, not BLOCKED for unfinished shared components when mock/fixture work remains possible. Mark an affected integration task BLOCKED only when its real-only acceptance cannot progress even after local setup/check preparation, naming the external owner, absent evidence and resume condition. Mock tests never replace real acceptance or allow an integration checkbox to be checked early.

## Implementation Strategy

### MVP first

After T001 approval, deliver US1's narrow seeded route with required US3 security and actual approval/state/tools/reviewer via T024/T025/T028. Demonstrate it as the first slice only. Full UC-03 remains unverified until repair/replan/review/security/restart and complete evaluation tasks T029–T033 pass. No runtime code is created by this ledger.

### Incremental and parallel delivery

Develop accepted contract mocks once (T004), then run independent story lanes on saved-state fixtures. Integrate real components at named tasks, serially merge shared-file changes, rerun affected checks and let only the coordinator update status. Report mode mock/real, exact revisions/commands/exits and limitations in every handoff. Do not publish tickets via to-tickets in this request.

## Phase 2 integration corrections

- [X] T035 Preserve Node.js 24 source-test discovery and compiled runtime-test compatibility per FR-013 (partial).
  - **Owner**: Tai / integration lane.
  - **Dependencies**: T003; apply the same import convention to T004 files before final publication.
  - **Owned Paths**: tsconfig.json; src/contracts/foundation/uc03.ts (erasable TypeScript syntax only); tests/runtime/contract/uc03.test.ts; relative imports in T004 support/tests when integrated.
  - **Acceptance Checks**: Reproduce the publication failure from `node --test` discovering TypeScript tests with unresolved `.js` imports. Use source-resolvable relative imports and compiler rewriting for emitted JavaScript, preserving strict checking and dependency versions. Node 24 source discovery and compiled runtime tests both pass without transformation flags or prebuilt source-side JavaScript. This is a Phase 2 test-tooling correction, not authorization for later runtime phases.

## Phase 2 review corrections

- [X] T036 Use the canonical validation-error type in the controlled repository mock per plan: strict TypeScript boundaries (partial).
  - **Owner**: Tai / test-support lane.
  - **Dependencies**: T004.
  - **Owned Paths**: tests/runtime/support/uc03/fake-repository.ts.
  - **Acceptance Checks**: Replace the unnecessary `unknown[]` / `as never` validation-error cast with the canonical `ValidationError[]` type. Preserve behavior and pass strict typecheck plus existing provider/repository vectors; no additional runtime capability.

## Atomic Admission Amendment: Proposed Phase 5 Task Decomposition

**Scope**: Mock-backed implementation decomposition for the approved atomic admission amendment in contracts/atomic-admission-amendment.md, UC-03 0.2.0 and UC-05 uc05-approval/0.2-draft.

**Status**: APPROVED DESIGN / TASK DECOMPOSITION DRAFT / PARTIALLY RELEASED. The design and task preparation were approved as recorded in contracts/decisions.md#atomic-admission-amendment-approval-and-task-preparation and passed two independent planning reviews. The user released T037–T041 first, complete locally through T041's intentional behavioral RED checkpoint, then released mock-backed T042–T066 and T022. T042-T056 are complete locally after focused integration checks; T057-T061 and prerequisite T022 are checked after scoped integrated verification, and T062 is complete at its integrated behavioral RED checkpoint. T063 is checked after its integrated per-check admission correction at 8e49ce4 and T064 is checked at the accepted integrated behavioral RED checkpoint; T065 is checked after integrated mechanical verification; T066 remains unchecked because Spec R2 finding SPEC-R1-003 leaves required Section 10 acceptance unestablished; see `.agent-work/2026-10-26/uc03-t062-t066-merger/targeted-gap-diagnosis-r3.md`. Task IDs and dependencies report scope and progress; they do not release successor work.

**Boundaries**: T022 is complete and checked at its mock-backed prerequisite checkpoint. Phase 6 (T026+) and real gates (T024, T025, T028+) remain separately gated. No real persistence, production configuration, provider selection, kernel containment, adapter delivery, or Phase 6 execution is claimed.

**Migration rule**: Introduce v0.2 APIs and port shapes additively in a separate versioned module (`ports-v02.ts`); do not add required methods or optional-context overloads to the existing v0.1 `ports.ts` interfaces during migration. Keep all v0.1 source callers and implementers compiling until their versioned successors are ready. Any temporary compatibility path must have its own explicit version and test-only name, fail closed in production composition, and never grant effect authority or satisfy v0.2 production admission. Missing context, v0.1 context, or an old claim ID never authorizes an effect. No implicit production fallback is allowed. The canonical cutover is a distinct final task after every required producer, receiver, fixture, and consumer migration is complete.

- [X] T037 [US3] Add runnable v0.2 admission-validator RED scaffolding and additive port declarations in src/contracts/foundation/uc03/v02/admission.ts, ports-v02.ts, and tests/runtime/contract/atomic-admission.test.ts.
  - **Owner**: Tai / shared-contracts lane.
  - **Dependencies**: T003, T004.
  - **Owned Paths**: src/contracts/foundation/uc03/v02/admission.ts; src/contracts/foundation/uc03/v02/ports.ts; src/contracts/foundation/uc03.ts; tests/runtime/contract/atomic-admission.test.ts.
  - **Acceptance Checks**: Add a separate versioned v0.2 admission API and exported neutral fail-closed validator bodies for repository and provider admission. Add StatePortV02, RepositoryPortV02, ModelPortV02, and ExecutionGuardV02 declarations in ports-v02.ts and export them from the stable barrel. Keep every v0.1 type, ports.ts signature, and validator source-compatible; do not use an optional context overload. Tests import the real scaffold and assert that a valid repository/provider context would be accepted, so the RED is assertion-only; malformed, absent, cross-branch, or unbounded inputs still deny. The source and emitted test runners must collect and reach those assertions. pnpm run typecheck and pnpm run build pass at this checkpoint.

- [X] T038 [US3] Implement v0.2 action, command-view, and provider-admission validators in src/contracts/foundation/uc03/v02/admission.ts.
  - **Owner**: Tai / shared-contracts lane.
  - **Dependencies**: T037.
  - **Owned Paths**: src/contracts/foundation/uc03/v02/admission.ts; src/contracts/foundation/uc03/v02/ports.ts; src/contracts/foundation/uc03.ts; tests/runtime/contract/atomic-admission.test.ts.
  - **Acceptance Checks**: Turn T037's valid-input assertions green. Keep the new v0.2 port declarations additive and leave v0.1 ports.ts signatures unchanged. Compute the canonical action and request-content digests from exact normalized payloads; validate command-view revision, admitted file digests, exclusions version, scratch identity, read-only fact, isolation reference and every applicable finite bound. Validate provider role, provider/config/pricing identity, decision-authority generation and explicit pre-plan-diagnostic versus approved-plan applicability. Reject missing/fabricated branch fields without filling them from another receipt. Typecheck, build, source tests, and emitted tests pass.

- [X] T039 [US3] Add runnable attempt/outcome-validator RED scaffolding in src/contracts/foundation/uc03/v02/attempt.ts and tests/runtime/contract/atomic-admission.test.ts.
  - **Owner**: Tai / shared-contracts lane.
  - **Dependencies**: T038.
  - **Owned Paths**: src/contracts/foundation/uc03/v02/attempt.ts; src/contracts/foundation/uc03.ts; tests/runtime/contract/atomic-admission.test.ts.
  - **Acceptance Checks**: Add additive v0.2 types and neutral validator exports for separate task/control version domains, claim closure, AttemptOutcomeReceipt repository/provider branches, and AttemptReconciliationReceipt uncertain/observed-unsettled branches. Add executable assertions for valid branch examples, S0/C0/E0 -> S0/C1/E0 -> attempt progression, missing fields, fabricated pre-plan fields and cross-branch fields. Keep existing v0.1 validators unchanged. RED must be assertion-only; typecheck and build pass.

- [X] T040 [US3] Implement v0.2 attempt, outcome, and reconciliation validators in src/contracts/foundation/uc03/v02/attempt.ts.
  - **Owner**: Tai / shared-contracts lane.
  - **Dependencies**: T039.
  - **Owned Paths**: src/contracts/foundation/uc03/v02/attempt.ts; src/contracts/foundation/uc03.ts; tests/runtime/contract/atomic-admission.test.ts.
  - **Acceptance Checks**: Turn T039's valid branch and progression assertions green. Validate ClaimClosureReceipt only with proof of no committed attempt and a fenced recipient. Validate exact predecessor identity for uncertain and observed-unsettled reconciliation. Validate protocol-owned task/control increments and reject stale task/control versions. Repository receipts require actionDigest; provider receipts require request ID/content digest, role, admission ref and budget refs. Typecheck, build, source tests, and emitted tests pass.

- [X] T041 [US3] Add runnable test-only StatePortV02 journal RED scaffolding in tests/runtime/support/uc03/memory-state.ts and tests/runtime/contract/atomic-admission-mocks.test.ts.
  - **Owner**: Tai / test-support lane, coordinating external X04-STATE.
  - **Dependencies**: T040.
  - **Owned Paths**: tests/runtime/support/uc03/memory-state.ts; tests/runtime/support/uc03/state-fixtures.ts; tests/runtime/contract/atomic-admission-mocks.test.ts.
  - **Acceptance Checks**: Add a separate versioned MemoryStatePortV02 adapter with compile-safe neutral journal methods typed by StatePortV02. Keep MemoryStatePort's existing v0.1 `implements StatePort` contract unchanged. Tests exercise the real v0.2 adapter methods and assert claim CAS, one-use beginAttempt, recordOutcome, reconcileObservedOutcome, closeUnattemptedClaim, and predecessor-bound reconcileUncertain. Positive vectors reach assertions and fail behaviorally; no type/import/collection failure is accepted. Typecheck and build pass.

- [X] T042 [US3] Implement the separate test-only StatePortV02 journal adapter in tests/runtime/support/uc03/memory-state.ts.
  - **Owner**: Tai / test-support lane, coordinating external X04-STATE.
  - **Dependencies**: T041.
  - **Owned Paths**: tests/runtime/support/uc03/memory-state.ts; tests/runtime/support/uc03/state-fixtures.ts; tests/runtime/contract/atomic-admission-mocks.test.ts.
  - **Acceptance Checks**: Turn T041 green using StatePortV02 without expanding the v0.1 StatePort contract. Keep the original MemoryStatePort v0.1 behavior and compile surface available beside the versioned mock. Cover atomic simulated claim CAS, single-use attempt consumption, exact outcome/reconciliation predecessors, preserved current holds, monotone task/control versions, one repair allowance at beginAttempt, one provider reservation, and zero repository provider charges. Duplicate IDs, open claims, stale versions, and unfenced actors deny with zero state/accounting changes. Label evidence test-only; do not claim durable persistence or actual restart. Typecheck, build, source tests, and emitted tests pass.

- [X] T043 [US3] Add runnable UC-05 v0.2 receipt RED scaffolding in src/contracts/approvals/contracts.ts and tests/runtime/approvals/contracts.test.ts.
  - **Owner**: Tai / approval-contracts lane, coordinating external X05-GATE.
  - **Dependencies**: T040.
  - **Owned Paths**: src/contracts/approvals/contracts.ts; tests/runtime/approvals/contracts.test.ts.
  - **Acceptance Checks**: Add additive uc05-approval/0.2-draft receipt types and neutral validators beside the still-available v0.1 records. RED tests call those exports and assert acceptance of valid branch-specific receipts plus rejection of missing/cross-branch fields and old v0.1 claims at the v0.2 validator. Existing v0.1 tests continue to compile. Typecheck and build pass; the v0.2 source/emitted test failure is assertion-only.

- [X] T044 [US3] Implement UC-05 v0.2 receipt validators in src/contracts/approvals/contracts.ts.
  - **Owner**: Tai / approval-contracts lane, coordinating external X05-GATE.
  - **Dependencies**: T043.
  - **Owned Paths**: src/contracts/approvals/contracts.ts; tests/runtime/approvals/contracts.test.ts.
  - **Acceptance Checks**: Turn T043 green for PolicyEvaluationReceipt, ActionDecisionReceipt, ProviderAdmissionReceipt, ClaimClosureReceipt, and v0.2 DispatchClaim; retain explicit coder/reviewer roles and plan applicability. Old v0.1 claims remain readable only by the old validator and are rejected by v0.2 admission validators. Do not replace or make required the v0.1 schemas before downstream migrations. Typecheck, build, source tests, and emitted tests pass.

- [X] T045 [US3] Add runnable UC-05 policy/service RED tests and additive v0.2 API scaffolding in src/approvals/policy.ts and tests/runtime/approvals/service.test.ts.
  - **Owner**: Tai / approval-service lane, coordinating external X05-GATE.
  - **Dependencies**: T044.
  - **Owned Paths**: src/approvals/policy.ts; src/approvals/service.ts; src/approvals/plan-binding.ts; tests/runtime/approvals/policy.test.ts; tests/runtime/approvals/service.test.ts; tests/runtime/approvals/plan-binding.test.ts; tests/runtime/approvals/plan-context.test.ts.
  - **Acceptance Checks**: Add a versioned policy/service surface with neutral fail-closed behavior and runnable tests. Assert immutable current-policy receipts, exact action/plan bindings, a separate provider subject for coder/reviewer, and both pre-plan-diagnostic and approved-plan branches. RED is an assertion failure from the neutral result, never a missing import or required-port type error. Typecheck and build pass.

- [X] T046 [US3] Implement UC-05 v0.2 policy evaluation, provider admission, and plan binding in src/approvals/policy.ts and src/approvals/service.ts.
  - **Owner**: Tai / approval-service lane, coordinating external X05-GATE.
  - **Dependencies**: T045.
  - **Owned Paths**: src/approvals/policy.ts; src/approvals/service.ts; src/approvals/plan-binding.ts; tests/runtime/approvals/policy.test.ts; tests/runtime/approvals/service.test.ts; tests/runtime/approvals/plan-binding.test.ts; tests/runtime/approvals/plan-context.test.ts.
  - **Acceptance Checks**: Turn T045 green without interpreting policy in UC-03 or UC-04. Publish immutable, branch-matched receipts with current decision-authority generation; provider requests use their own subject and receipt. Pre-plan diagnostic receipts bind criteria/purpose without a fabricated plan; approved-plan receipts bind the exact plan digest/reference. Typecheck, build, source tests, and emitted tests pass.

- [X] T047 [US3] Add runnable UC-05 control/recovery RED tests and additive publication scaffolding in src/approvals/control.ts and tests/runtime/approvals/control.test.ts.
  - **Owner**: Tai / approval-control lane, coordinating external X05-GATE.
  - **Dependencies**: T042, T044, T046.
  - **Owned Paths**: src/approvals/control.ts; src/approvals/recovery.ts; tests/runtime/approvals/control.test.ts; tests/runtime/approvals/restart-admission.test.ts.
  - **Acceptance Checks**: Exercise the real control/continuation SUT through neutral v0.2 scaffolding. Assert both policy-publication/beginAttempt race orders, pause/rejection before begin, unattempted claim closure only after fencing, and that createApprovalContinuation returns approval/claim state only. Assert a raw claim ID and an old v0.1 claim never become executor capability. Keep publication an explicit call to the UC-04 journal port; do not add UC-04 persistence to src/approvals/. Typecheck and build pass; RED is assertion-only.

- [X] T048 [US3] Implement UC-05 v0.2 control publication and admission-only recovery in src/approvals/control.ts and src/approvals/recovery.ts.
  - **Owner**: Tai / approval-control lane, coordinating external X05-GATE.
  - **Dependencies**: T047.
  - **Owned Paths**: src/approvals/control.ts; src/approvals/recovery.ts; tests/runtime/approvals/control.test.ts; tests/runtime/approvals/restart-admission.test.ts.
  - **Acceptance Checks**: Turn T047 green using the UC-04-owned journal port for authority publication and claim lifecycle requests; UC-05 retains policy/decision authority and adds no second journal. Preserve approval meaning, but never treat claimId as an execution capability. Cover both publication/beginAttempt orders and claim closure after a fenced no-attempt proof. Mock evidence only; typecheck, build, source tests, and emitted tests pass.

- [X] T049 [US3] Add runnable repository-receiver RED tests and additive fail-closed scaffolding in src/foundation/repository-tools.ts, src/foundation/docker-workspace.ts, and tests/runtime/unit/repository-tools.test.ts.
  - **Owner**: Tai / repository-tools lane, shared foundation.
  - **Dependencies**: T040, T042, T044, T048.
  - **Owned Paths**: src/foundation/repository-tools.ts; src/foundation/docker-workspace.ts; tests/runtime/unit/repository-tools.test.ts; tests/runtime/unit/docker-workspace.test.ts.
  - **Acceptance Checks**: Add separate compile-safe RepositoryPortV02 receiver entrypoints typed by ports-v02.ts; they fail closed until T050, while the v0.1 RepositoryPort and its implementers remain source-compatible. Tests use spies/barriers on the real methods and require a valid context to reach the controller once; the neutral stub must fail only the positive behavioral assertions. For listDir (repository-tools.ts:299), readFile (:353), and searchCode (:398), assert zero filesystem reads when paused or any claim is open. For applyPatch, runCommand, and runTests, cover missing context, stale writer/view, and the pre-invoke barrier. The tests must target StructuredCommandExecutor.execute through its controller boundary, not only guard callers. Typecheck and build pass.

- [X] T050 [US3] Implement repository receiver admission, workspace leases, and read holds in src/foundation/repository-tools.ts and src/foundation/docker-workspace.ts.
  - **Owner**: Tai / repository-tools lane, shared foundation.
  - **Dependencies**: T049, T042, T044, T048.
  - **Owned Paths**: src/foundation/repository-tools.ts; src/foundation/repository-admission.ts; src/foundation/repository-attempt-start-recovery.ts; src/foundation/repository-claim-lifecycle.ts; src/foundation/repository-command-outcome.ts; src/foundation/repository-outcome.ts; src/foundation/repository-read.ts; src/foundation/repository-receiver.ts; src/foundation/repository-types.ts; src/foundation/docker-workspace.ts; src/foundation/docker-workspace-manager.ts; src/foundation/docker-workspace-policy.ts; src/foundation/docker-workspace-types.ts; src/foundation/docker-command-executor.ts; src/foundation/docker-command-plan.ts; src/foundation/docker-view-builder.ts; tests/runtime/unit/repository-tools.test.ts; tests/runtime/unit/docker-workspace.test.ts.
  - **Acceptance Checks**: Turn T049 green. ControlledRepositoryTools' v0.2 receiver methods for applyPatch, runCommand, and runTests each acquire the appropriate workspace lease, verify pinned view/base data, call UC-04 beginAttempt exactly once, and pass that same attempt identity to StructuredCommandExecutor.execute / the patch receiver. At the controller invocation boundary (docker-workspace.ts:1174), authenticate the adapter incarnation and fencing generation and consume one serialized process-local bit immediately before invoke; do not call beginAttempt a second time. Duplicate/pre-invoke, restart/new-incarnation, and old-actor tests cover patch, command, and test receivers. A pause or any open claim causes zero listDir/readFile/searchCode filesystem reads and zero command/patch/test effects. Keep the v0.1 RepositoryPort signature and existing implementers compiling; no v0.1 compatibility method may fall through to a v0.2 production effect. Typecheck, build, source tests, and emitted tests pass.

- [X] T051 [US3] Add runnable provider-ingress RED tests and additive fail-closed scaffolding in src/foundation/model.ts and tests/runtime/unit/model.test.ts.
  - **Owner**: Tai / model lane, shared foundation.
  - **Dependencies**: T040, T042, T044, T046, T048.
  - **Owned Paths**: src/foundation/model.ts; src/foundation/model-v02.ts; src/foundation/provider-admission.ts; tests/runtime/unit/model.test.ts.
  - **Acceptance Checks**: Add a separately versioned provider-admission entrypoint without changing the v0.1 provider method signature. Tests inject a valid coder or reviewer ProviderAdmissionReceipt, a controlled state port, and a transport spy. Positive coder/reviewer dispatch assertions fail behaviorally against the neutral stub; missing, stale, duplicate, or cross-role contexts produce zero transport and zero extra reservation. Typecheck and build pass.

- [X] T052 [US3] Implement provider admission at the ModelPort ingress in src/foundation/model.ts.
  - **Owner**: Tai / model lane, shared foundation.
  - **Dependencies**: T051, T042, T044, T046, T048.
  - **Owned Paths**: src/foundation/model.ts; tests/runtime/unit/model.test.ts.
  - **Acceptance Checks**: Turn T051 green for the versioned ModelPortV02 ingress for both coder and reviewer. Bind one stable provider request and its exact ProviderAdmissionReceipt; obtain one UC-04 claim/beginAttempt and exactly one pre-network reservation; consume the provider receiver-local one-shot only at the transport invocation boundary. A duplicate request reuses the existing claim/reservation and never invokes transport twice; a fresh competing request is denied with zero transport. Preserve observed-usage settlement and uncertain-charge behavior. Keep the v0.1 ModelPort signature compiling until canonical cutover; provider requests remain outside RepositoryPort. Typecheck, build, source tests, and emitted tests pass.

- [X] T053 [US3] Add runnable UC-03 fixture-forwarding RED tests in tests/runtime/support/uc03/provider-mocks.test.ts and tests/runtime/contract/uc03-port-conformance.test.ts.
  - **Owner**: Tai / test-support lane.
  - **Dependencies**: T050, T052, T048.
  - **Owned Paths**: tests/runtime/support/uc03/fake-repository.ts; tests/runtime/support/uc03/port-fixtures.ts; tests/runtime/support/uc03/scripted-approval.ts; tests/runtime/support/uc03/scripted-model.ts; tests/runtime/support/uc03/scripted-reviewer.ts; tests/runtime/support/uc03/provider-mocks.test.ts; tests/runtime/contract/uc03-port-conformance.test.ts.
  - **Acceptance Checks**: Add neutral v0.2 fixture forwarding methods and runnable tests using the actual fixture objects. Include the existing direct effect calls in provider-mocks.test.ts; assert that v0.2 positive forwarding preserves the exact attempt identity and outcome, while missing/stale context causes zero mock effect/transport/accounting changes. Keep any v0.1-only fake tests explicitly labelled as compatibility tests and exclude them from v0.2 acceptance. Typecheck and build pass; RED is assertion-only.

- [X] T054 [US3] Migrate UC-03 mock and conformance fixtures to v0.2 in tests/runtime/support/uc03/fake-repository.ts and tests/runtime/support/uc03/provider-mocks.test.ts.
  - **Owner**: Tai / test-support lane.
  - **Dependencies**: T053.
  - **Owned Paths**: tests/runtime/support/uc03/fake-repository.ts; tests/runtime/support/uc03/port-fixtures.ts; tests/runtime/support/uc03/scripted-approval.ts; tests/runtime/support/uc03/scripted-model.ts; tests/runtime/support/uc03/scripted-reviewer.ts; tests/runtime/support/uc03/provider-mocks.test.ts; tests/runtime/contract/uc03-port-conformance.test.ts.
  - **Acceptance Checks**: Turn T053 green. Every mock wrapper forwards the same typed v0.2 context, attempt identity, and returned outcome without synthesizing authority or double-consuming an attempt. Add versioned fixture adapters without breaking existing v0.1 ports or fixtures. Explicit missing-context cases assert zero reads/effects/transport where applicable. Move uc03-port-conformance.test.ts here so it is not ahead of its fixtures. Keep all provenance marked mock; compatibility fixtures cannot pass production admission or satisfy real-conformance gates. Typecheck, build, source tests, and emitted tests pass.

- [X] T055 [US3] Add runnable approval presentation/CLI RED tests and additive v0.2 scaffolding in src/approvals/presentation.ts and tests/runtime/approvals/cli.test.ts.
  - **Owner**: Tai / approval-control lane, coordinating external X05-GATE.
  - **Dependencies**: T044, T048.
  - **Owned Paths**: src/approvals/presentation.ts; src/approvals/presentation-v02-validation.ts; src/approvals/cli.ts; tests/runtime/approvals/cli.test.ts.
  - **Acceptance Checks**: Add a versioned v0.2 presentation/CLI scaffold and tests for valid current records, missing/cross-branch fields, and old-version data at the v0.2 boundary. Keep v0.1 display behavior available only for explicitly versioned compatibility reads. The new tests reach neutral exports and fail only on assertions. Typecheck and build pass.

- [X] T056 [US3] Migrate approval presentation and CLI records to v0.2 in src/approvals/presentation.ts and src/approvals/cli.ts.
  - **Owner**: Tai / approval-control lane, coordinating external X05-GATE.
  - **Dependencies**: T055.
  - **Owned Paths**: src/approvals/presentation.ts; src/approvals/presentation-v02-validation.ts; src/approvals/cli.ts; tests/runtime/approvals/cli.test.ts.
  - **Acceptance Checks**: Turn T055 green for SafePresentation and emitted CLI records with an explicit schema version and branch-matched data. Reject v0.1 records on the v0.2 path; retain only deliberate versioned compatibility display, with no effect authority. Typecheck, build, source tests, and emitted tests pass.

- [X] T057 [US3] Add runnable UC-05 mock-forwarding RED tests in tests/runtime/support/uc05/mock-store.ts and tests/runtime/approvals/mock-ports.test.ts.
  - **Owner**: Tai / approval-test-support lane, coordinating external X05-GATE.
  - **Dependencies**: T048, T056.
  - **Owned Paths**: tests/runtime/support/uc05/mock-store.ts; tests/runtime/support/uc05/mock-context.ts; tests/runtime/support/uc05/fixtures.ts; tests/runtime/support/uc05/mock-recovery.ts; tests/runtime/approvals/mock-ports.test.ts.
  - **Acceptance Checks**: Add compile-safe v0.2 fixture scaffolds and behavioral tests for positive forwarding of authority/claim/outcome receipts and missing-context zero effects. Verify an old claim ID alone never starts an effect. The RED reaches assertions against the actual fixtures, not missing exports or type failures. Typecheck and build pass.

- [X] T058 [US3] Migrate UC-05 mock store, context, fixtures, and recovery to v0.2 in tests/runtime/support/uc05/mock-store.ts and tests/runtime/approvals/mock-ports.test.ts.
  - **Owner**: Tai / approval-test-support lane, coordinating external X05-GATE.
  - **Dependencies**: T057.
  - **Owned Paths**: tests/runtime/support/uc05/mock-store.ts; tests/runtime/support/uc05/mock-context.ts; tests/runtime/support/uc05/fixtures.ts; tests/runtime/support/uc05/mock-recovery.ts; tests/runtime/approvals/mock-ports.test.ts.
  - **Acceptance Checks**: Turn T057 green. Forwarding fixtures preserve exact record versions, claim/attempt identities and outcomes; missing context and legacy v0.1 claim IDs have zero effects. All stores remain deterministic in-memory test fixtures and make no durability/restart claim. Typecheck, build, source tests, and emitted tests pass.

- [X] T059 [US3] Add the typed neutral v0.2 guard signature scaffold and amended behavioral RED assertions in src/foundation/execution-guard.ts and tests/runtime/contract/execution-guard.test.ts.
  - **Owner**: Tai / execution-test lane (shared foundation).
  - **Dependencies**: T021, T040, T042, T044, T046, T048, T050, T052, T054, T056, T058.
  - **Owned Paths**: src/foundation/execution-guard.ts (signature-only additive v0.2 typed neutral no-dispatch entrypoint/options; keep the v0.1 signature unchanged); tests/runtime/contract/execution-guard.test.ts (both paths transfer to T022 only after this RED checkpoint).
  - **Acceptance Checks**: Preserve the existing v0.1 denial and tampered-approvable-digest regressions. Add only the typed v0.2 neutral no-dispatch entrypoint/options to the real guard source; do not add guard behavior or dispatch in this RED task. Add runnable positive admission and typed receipt/state/control/context/receiver-handoff assertions against that real neutral SUT. The valid expected dispatch must fail as a behavioral assertion; missing imports, type errors, test collection failures, or mocking the SUT do not count as RED. Keep the v0.1 ExecutionGuard signature source-compatible. Typecheck and build pass, and source/emitted test runs reach the expected assertions. After the valid-dispatch RED is recorded, transfer both source and test paths to T022 for GREEN.

- [X] T060 [US3] Add repair-consumer behavioral RED assertions in tests/runtime/unit/uc03-repair.test.ts.
  - **Owner**: Tai / repair-test lane.
  - **Dependencies**: T018, T022, T054.
  - **Owned Paths**: tests/runtime/unit/uc03-repair.test.ts.
  - **Acceptance Checks**: Cover single-owner repair reservation/attempt accounting, exact admitted patch identity and outcome, no second state CAS, and zero effects on missing/stale context or an open claim. Update the test-only forwardPublicStatePort wrapper at its current definition near line 262 to accept and transparently forward StatePortV02 journal operations plus the exact result; keep existing v0.1 test callers compiling. A valid patch must fail against the pre-migration consumer by assertion, not compile/collection failure. Typecheck and build pass.

- [X] T061 [US3] Migrate the repair consumer to guard-owned v0.2 accounting in src/uc03/repair.ts and src/uc03/repair-types.ts.
  - **Owner**: Tai / repair lane.
  - **Dependencies**: T060.
  - **Owned Paths**: src/uc03/repair.ts; src/uc03/repair-types.ts; tests/runtime/unit/uc03-repair.test.ts.
  - **Acceptance Checks**: Turn T060 green. Repair submits its proposed patch and repair allowance request to ExecutionGuardV02; the guard/UC-04 StatePortV02 journal own the single reservation, attempt consumption, outcome settlement, revision advance, and Verify transition. Repair does not repeat reservation or effect-state CAS. Failed/partial attempts consume the allowance once without refund; unattempted claims close only with the approved fenced proof. The forwardPublicStatePort test wrapper preserves each operation and exact response. Typecheck, build, source tests, and emitted tests pass.

- [X] T062 [US3] Add baseline and verification guarded-run RED assertions in tests/runtime/unit/uc03-investigation.test.ts and tests/runtime/unit/uc03-verification.test.ts.
  - **Owner**: Tai / investigation-verification test lane.
  - **Dependencies**: T013, T014, T022, T054.
  - **Owned Paths**: tests/runtime/unit/uc03-investigation.test.ts; tests/runtime/unit/uc03-verification.test.ts.
  - **Acceptance Checks**: Add behavioral assertions for the two existing direct callers (investigation.ts:886 and verification.ts:741). Baseline runTests must be admitted under the pre-plan diagnostic branch without a plan decision; verification must carry the approved-plan binding. Missing context, pause, or an open claim yields zero repository/test effects. RED must be assertion-only while v0.2 APIs remain additive. Typecheck and build pass.
  - **Verification Evidence**: Integrated at `885d007b5837990d3846b9628182eba57ab064fc`; see `.agent-work/2026-10-25/uc03-t062-t066-preflight/t062-integration-evidence.md`.

- [X] T063 [US3] Route baseline investigation and verification through guarded v0.2 runTests in src/uc03/investigation.ts and src/uc03/verification.ts.
  - **Owner**: Tai / investigation-verification lane.
  - **Dependencies**: T062.
  - **Owned Paths**: src/uc03/investigation.ts; src/uc03/verification.ts; tests/runtime/unit/uc03-investigation.test.ts; tests/runtime/unit/uc03-verification.test.ts.
  - **Acceptance Checks**: Turn T062 green. Both callers use ExecutionGuardV02 and RepositoryPortV02; no direct v0.1 repository.runTests(check) call can launch work on the v0.2 path. Preserve the branch distinction: baseline diagnostics require no fabricated plan, while verification requires the current approved plan. Missing/malformed context denies before invocation; later repository mutation invalidates prior evidence. Typecheck, build, source tests, and emitted tests pass.
  - **Verification Evidence**: Mechanically integrated at `663c4d97fb63abbfbe5032bdadac878d512bc477`; handoff hashes and exact owned paths verified. Latest SPEC-R2-004 correction integrated at `8e49ce4867528177c4d391a61ba7a9c05413ee88` after the six-path handoff verified at `cdba4fe5a0d06079e410ffbc528a7574afbe9f92`. Worker reports source/emitted consumer tests 223/223 each and exact six-path typecheck/emitted build pass. It supplies existing current v0.2 admission per check and adds no receipt schema. Evidence: `.agent-work/2026-10-26/uc03-t062-t066-merger/uc03-t063-multicheck-fix-20261026/finding-ledger.md`.

- [X] T064 [US3] Add runnable canonical-cutover RED tests and a fail-closed versioned selector in src/contracts/foundation/uc03/v02/cutover.ts and tests/runtime/contract/atomic-admission-cutover.test.ts.
  - **Owner**: Tai / shared-foundation integration lane.
  - **Dependencies**: T022, T048, T054, T056, T058, T061, T063.
  - **Owned Paths**: src/contracts/foundation/uc03/v02/cutover.ts; src/contracts/foundation/uc03.ts; tests/runtime/contract/atomic-admission-cutover.test.ts.
  - **Acceptance Checks**: Add a neutral fail-closed selector whose tests require canonical v0.2 admission only after every listed migration checkpoint is present. Assert zero effects for no context, v0.1 context, old claim ID, open claim, or missing migration checkpoint. The valid fully migrated v0.2 mock composition must reach a behavioral assertion against the neutral selector. Typecheck and build pass; RED is assertion-only.
  - **Verification Evidence**: Accepted at integrated commit 39bc2bd8ea9aa01d0a7e5985e0270e4d718816c9 (parent 379f32ab491a0ca93bb975fbd700c0690112d4c9). Handoff hashes and exact owned paths verified; typecheck/build exit 0; source and emitted T064 tests each report 6 passed and one intended positive-admission assertion failure. Current prerequisite source/emitted replay passes for T038/T040, T042, T044, T046, T048, T050, T052, T054, T056, T058, T061, T063, and T022. Evidence: .agent-work/2026-10-25/uc03-t062-t066-preflight/merger-t064-t065-preflight/t064-integration-evidence.md.

- [X] T065 [US3] Perform explicit v0.2 canonical cutover and legacy rejection in src/contracts/foundation/uc03/v02/cutover.ts and src/foundation/execution-guard.ts.
  - **Owner**: Tai / shared-foundation integration lane.
  - **Dependencies**: T064.
  - **Owned Paths**: src/contracts/foundation/uc03/v02/cutover.ts; src/contracts/foundation/uc03.ts; src/foundation/execution-guard.ts; src/approvals/recovery.ts; tests/runtime/contract/atomic-admission-cutover.test.ts.
  - **Acceptance Checks**: Turn T064 green only after T038, T040, T042, T044, T046, T048, T050, T052, T054, T056, T058, T061, and T063 pass. The canonical mock composition accepts only explicit v0.2 records and rejects legacy/no-context/raw-claim-ID paths before any effect. Any retained compatibility is separately versioned, test-only and fail-closed; it cannot grant production authority or satisfy v0.2 admission. Existing unresolved v0.1 claims are not backfilled; they stay blocked until UC-04 reconciles them from real evidence. This task does not activate real adapters or Phase 6. Typecheck, build, source tests, and emitted tests pass.
  - **Verification Evidence**: Mechanically accepted at `f75122634c24fc64d67eb48b74ffaa01d9c55c71`; handoff, direct-parent ancestry, clean checkout, assigned-path scope, and diff checks verified. Merger replay: typecheck/build exit 0; cutover source/emitted 10/10, guard 63/63, restart 21/21, repair 71/71, investigation/verification 205/205. Logs and limits: `.agent-work/2026-10-25/uc03-t062-t066-preflight/t065-merger-replay.md`.

- [ ] T066 [US3] Run the integrated 22-case deterministic atomic-admission acceptance matrix in tests/runtime/contract/atomic-admission-matrix.test.ts.
  - **Owner**: Tai / integration-test lane.
  - **Dependencies**: T038, T040, T042, T044, T046, T048, T050, T052, T054, T056, T058, T022, T061, T063, T065.
  - **Owned Paths**: tests/runtime/contract/atomic-admission-matrix.test.ts.
  - **Acceptance Checks**: Exercise all 22 cases from Section 10 with deterministic barriers and assert invocation count, reservation identity/count, digests, task/control versions, holds, open claims, repository revision, and recovery idempotency. Include the separate uncertain-receipt/final-reconciliation case: a conflicting outcome receipt cannot replace U, only `reconcileUncertain` with the exact uncertain predecessor can finalize it, observed-unsettled recovery keeps its distinct predecessor operation, repeated final reconciliation is idempotent, and stale/conflicting replays leave holds and accounting unchanged. Each case already has focused behavioral ownership in the case map below; this task adds integrated cross-boundary flows and does not replace those tests. Source and emitted matrix tests pass. Evidence remains controlled mock-only.
  - **Current Verification Evidence**: The matrix-only worker handoff was verified at `cdba4fe5a0d06079e410ffbc528a7574afbe9f92` and integrated at `0109aaa1dff382b03eee5fbb3a0549809019942a`. The observed-recovery repair handoff was verified at `0109aaa1dff382b03eee5fbb3a0549809019942a`; its three worktree hashes and exact owned paths matched, then it was committed as `63fa4468a7939f9ed8ae278f1aae785876b8dca0`. The coordinator replay at that candidate passed `pnpm run typecheck`, `pnpm run build`, and the five-file source and emitted suites (432/432 each); `git diff --check` and the normal staged-size hook passed. Case 10 now retries the exact validated reconciliation receipt after a committed response is lost, confirms one finalization and accounting event, and releases the writer lease only after settlement is confirmed. This is local mock evidence, not T066 acceptance: Spec R2 finding SPEC-R1-003 remains open. Remaining gaps include fresh-receiver recovery state, trusted evidence-invalidation refs/digests, public dispatched-state visibility, public checkpoint/fencing coverage, and other Section 10 assertions. See `.agent-work/2026-10-26/uc03-t062-t066-merger/targeted-gap-diagnosis-r3.md`; T066 remains unchecked.
  - **Open gaps (2026-11-30, matrix assertion pass)**: T066 stays unchecked. The matrix now asserts every Section 10 boundary value that public interfaces reach for Cases 1–22: invocation count, reservation identity and count, digests, task and control versions, holds, open claims, repository revision and recovery idempotency, including uncertain-receipt final reconciliation. An independent merger accepted the candidate as partial: source matrix 25/25, `atomic-admission*` contract suites 190/190, `tsc --noEmit`, eslint and prettier all exit 0. Four gaps need a UC-04 decision because they require state-port surfaces UC-03 does not own: (1) a durable observed-recovery cursor for a fresh receiver (R3 L46); (2) a trusted invalidation ref/digest source for named-patch `invalidatedEvidence` (L47); (3) a public `dispatched` transition and fencing surface on StatePortV02 (L48); (4) a public way to stage the Case 10/18 same-version task-state conflict (L49). `MemoryStatePort.checkpoint()` accepts a same-version state only when it is identical, and `transition()` rejects same-node advances, so Cases 10 and 18 keep the existing test-only `internalSetTask` setup. Evidence: `.agent-work/2026-11-29/uc03-ledger-closeout/T066/handoff.md` and `merger/T066-verdict.md`.

### Checkpoint matrix

At every RED and GREEN checkpoint, pnpm run typecheck and pnpm run build must both exit 0. RED source and emitted runs must collect the real SUT and fail only at the intended behavioral assertion; GREEN source and emitted runs must pass. For each source path below, the emitted path is the same relative path under dist/ with .ts changed to .js.

| RED -> GREEN owner pair | Focused source check | Focused emitted check | Expected checkpoint state |
|---|---|---|---|
| T037 -> T038 | node --test tests/runtime/contract/atomic-admission.test.ts | node --test dist/tests/runtime/contract/atomic-admission.test.js | T037: behavioral assertion RED; T038: green |
| T039 -> T040 | node --test tests/runtime/contract/atomic-admission.test.ts | node --test dist/tests/runtime/contract/atomic-admission.test.js | T039: behavioral assertion RED; T040: green |
| T041 -> T042 | node --test tests/runtime/contract/atomic-admission-mocks.test.ts | node --test dist/tests/runtime/contract/atomic-admission-mocks.test.js | T041: behavioral assertion RED; T042: green |
| T043 -> T044 | node --test tests/runtime/approvals/contracts.test.ts | node --test dist/tests/runtime/approvals/contracts.test.js | T043: behavioral assertion RED; T044: green |
| T045 -> T046 | node --test tests/runtime/approvals/policy.test.ts tests/runtime/approvals/service.test.ts tests/runtime/approvals/plan-binding.test.ts tests/runtime/approvals/plan-context.test.ts | node --test dist/tests/runtime/approvals/policy.test.js dist/tests/runtime/approvals/service.test.js dist/tests/runtime/approvals/plan-binding.test.js dist/tests/runtime/approvals/plan-context.test.js | T045: behavioral assertion RED; T046: green |
| T047 -> T048 | node --test tests/runtime/approvals/control.test.ts tests/runtime/approvals/restart-admission.test.ts | node --test dist/tests/runtime/approvals/control.test.js dist/tests/runtime/approvals/restart-admission.test.js | T047: behavioral assertion RED; T048: green |
| T049 -> T050 | node --test tests/runtime/unit/repository-tools.test.ts tests/runtime/unit/docker-workspace.test.ts | node --test dist/tests/runtime/unit/repository-tools.test.js dist/tests/runtime/unit/docker-workspace.test.js | T049: behavioral assertion RED; T050: green |
| T051 -> T052 | node --test tests/runtime/unit/model.test.ts | node --test dist/tests/runtime/unit/model.test.js | T051: behavioral assertion RED; T052: green |
| T053 -> T054 | node --test tests/runtime/support/uc03/provider-mocks.test.ts tests/runtime/contract/uc03-port-conformance.test.ts | node --test dist/tests/runtime/support/uc03/provider-mocks.test.js dist/tests/runtime/contract/uc03-port-conformance.test.js | T053: behavioral assertion RED; T054: green |
| T055 -> T056 | node --test tests/runtime/approvals/cli.test.ts | node --test dist/tests/runtime/approvals/cli.test.js | T055: behavioral assertion RED; T056: green |
| T057 -> T058 | node --test tests/runtime/approvals/mock-ports.test.ts | node --test dist/tests/runtime/approvals/mock-ports.test.js | T057: behavioral assertion RED; T058: green |
| T059 -> T022 | node --test tests/runtime/contract/execution-guard.test.ts | node --test dist/tests/runtime/contract/execution-guard.test.js | T059: typed neutral v0.2 scaffold and behavioral assertion RED; hand off source and tests; T022: green |
| T060 -> T061 | node --test tests/runtime/unit/uc03-repair.test.ts | node --test dist/tests/runtime/unit/uc03-repair.test.js | T060: behavioral assertion RED; T061: green |
| T062 -> T063 | node --test tests/runtime/unit/uc03-investigation.test.ts tests/runtime/unit/uc03-verification.test.ts | node --test dist/tests/runtime/unit/uc03-investigation.test.js dist/tests/runtime/unit/uc03-verification.test.js | T062: behavioral assertion RED; T063: green |
| T064 -> T065 | node --test tests/runtime/contract/atomic-admission-cutover.test.ts | node --test dist/tests/runtime/contract/atomic-admission-cutover.test.js | T064: behavioral assertion RED; T065: green |
| T066 integrated matrix | node --test tests/runtime/contract/atomic-admission-matrix.test.ts | node --test dist/tests/runtime/contract/atomic-admission-matrix.test.js | Green after all 22 mapped cases and the cutover checkpoint are accepted |
### Section 10 case ownership map

> The table maps all 22 Section 10 cases in order, including the separate uncertain-receipt/final-reconciliation case. T066 repeats these checks in one integrated suite, but each case first has focused source/test ownership at its implementing seam.

| Section 10 case | Focused owner and evidence path |
|---|---|
| 1. Policy/config publication wins before beginAttempt | T047-T048; tests/runtime/approvals/control.test.ts |
| 2. beginAttempt wins before policy publication or pause | T047-T048; tests/runtime/approvals/control.test.ts |
| 3. Pause/rejection after claim, before beginAttempt | T041-T042 and T047-T048; tests/runtime/contract/atomic-admission-mocks.test.ts, tests/runtime/approvals/control.test.ts |
| 4. Repository writer/view drift before beginAttempt | T049/T050; tests/runtime/unit/repository-tools.test.ts, tests/runtime/unit/docker-workspace.test.ts |
| 5. Duplicate successful receipt at one executor incarnation | T049/T050; tests/runtime/unit/repository-tools.test.ts, tests/runtime/unit/docker-workspace.test.ts |
| 6. Protocol-owned task/control version progression | T039-T042; tests/runtime/contract/atomic-admission.test.ts, tests/runtime/contract/atomic-admission-mocks.test.ts |
| 7. Fresh action/run ID while any claim is open | T041-T042; tests/runtime/contract/atomic-admission-mocks.test.ts |
| 8. Stale/duplicate executor actor after reconciliation | T049/T050; tests/runtime/unit/repository-tools.test.ts, tests/runtime/unit/docker-workspace.test.ts |
| 9. Crash or lost response at every boundary | T041-T042 and T051/T052; tests/runtime/contract/atomic-admission-mocks.test.ts, tests/runtime/unit/model.test.ts |
| 10. Settlement/checkpoint failure after patch | T041-T042 and T060-T061; tests/runtime/contract/atomic-admission-mocks.test.ts, tests/runtime/unit/uc03-repair.test.ts |
| 11. Exact uncertain versus observed-outcome predecessor | T039-T042; tests/runtime/contract/atomic-admission.test.ts, tests/runtime/contract/atomic-admission-mocks.test.ts |
| 12. Failed/partial repair attempt accounting | T060-T061; tests/runtime/unit/uc03-repair.test.ts |
| 13. Pre-plan baseline and test-only regression path | T062-T063; tests/runtime/unit/uc03-investigation.test.ts |
| 14. Provider request/claim race | T051/T052; tests/runtime/unit/model.test.ts |
| 15. Provider branch for coder and reviewer | T051/T052; tests/runtime/unit/model.test.ts |
| 16. Pre-plan outcome and idempotent settlement | T039-T042 and T051/T052; tests/runtime/contract/atomic-admission.test.ts, tests/runtime/contract/atomic-admission-mocks.test.ts, tests/runtime/unit/model.test.ts |
| 17. Cross-branch outcome/reconciliation fields | T037-T040 and T043-T044; tests/runtime/contract/atomic-admission.test.ts, tests/runtime/approvals/contracts.test.ts |
| 18. Observed patch plus task-state conflict | T041-T042 and T060-T061; tests/runtime/contract/atomic-admission-mocks.test.ts, tests/runtime/unit/uc03-repair.test.ts |
| 19. Provider budget regression | T051/T052; tests/runtime/unit/model.test.ts |
| 20. Patch workspace gate lifetime | T049/T050; tests/runtime/unit/repository-tools.test.ts, tests/runtime/unit/docker-workspace.test.ts |
| 21. Uncertain receipt vs final reconciliation | T039-T042; tests/runtime/contract/atomic-admission.test.ts, tests/runtime/contract/atomic-admission-mocks.test.ts |
| 22. Version migration and old continuation receipt | T043-T044, T047-T048, T055-T056, T064-T065; tests/runtime/approvals/contracts.test.ts, tests/runtime/approvals/control.test.ts, tests/runtime/approvals/cli.test.ts, tests/runtime/contract/atomic-admission-cutover.test.ts |

### Canonical cutover criteria

> T065 cannot be completed until all of the following are true:

1. Additive v0.2 contract and receipt validators, mock journal, UC-05 policy/control, repository receiver, provider ingress, fixtures, guard, repair, investigation, and verification checkpoints are accepted at their named tasks.
2. Every focused source/emitted checkpoint is green and every RED task was recorded as an assertion-only failure against a neutral real SUT export.
3. The cutover test proves that v0.1/no-context/raw-claim-ID submissions produce zero receiver invocations and zero state/accounting changes; only a complete v0.2 mock composition is admitted.
4. Any pre-cutover compatibility is separately versioned and test-only. It cannot route to a production executor or count as v0.2 acceptance.
5. An unresolved old claim remains blocked until UC-04 supplies evidence and reconciles it; no attempt, view, or authority data is fabricated.
6. T065 selects the canonical v0.2 mock contract only. Real UC-04/UC-05 adapters, production configuration, real container containment, Phase 6, and runtime release remain separate gates.

## Scoped batch authority — 2026-10-28

On 2026-10-28 (Asia/Bangkok), the user reported Tai had delegated full implementation and technical decisions within UC-03 T011 → T012 → UC-01 T013, including required specification/contract amendments. This releases only that sequential batch, its tests, independent review, context refresh and contributor publication. It supersedes earlier unreleased wording only for these tasks. No real LLM/provider, UC-04/UC-05 implementation, dispatch, automatic repair, production choices or other successor work is authorized.

The T011/T012 acceptance amendments above and [receiver contract](contracts/uc01-receiver.md) reconcile the historical skeleton requirement with already implemented investigation/verification. Their completion is not inferred from those predecessors. UC-01 T013 is the external successor after delivered T012, not a prerequisite for direct UC-03 intake.
