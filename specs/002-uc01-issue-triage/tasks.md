# Tasks: UC-01 Evidence-backed Issue Triage

**2026-12-16 update** — T015 is complete with two [approved exceptions](contracts/decisions.md#t015-acceptance-exceptions). The checked entries below supersede earlier status summaries. T016 completes the [integration review](quickstart.md#t016-integration-acceptance) on development `248e95ec`. Runtime remains `IMPLEMENTED_UNVERIFIED` pending real C18 billable recovery and C19 shared approval evidence. Both quality runs retain the C06 classification and routing failure. Project acceptance is open.

**Input**: [spec](spec.md), [plan](plan.md), [research](research.md), [data model](data-model.md), [schema](contracts/schema.md), [interfaces](contracts/interfaces.md), [acceptance](contracts/acceptance.md), [evaluation contract](contracts/evaluation.md).
**Status**: T001 artifact/consumer agreement approved on 2026-10-18, including reviewed signatures, finite fixture profile and path ownership; see [decisions](contracts/decisions.md). T001–T010 are complete after integrated verification. T002–T004 and Phase 3 T005–T006 implementation were separately authorized on 2026-10-18 (Asia/Bangkok); Phase 4 T007–T008 and Phase 5 T009–T010 were separately authorized on 2026-10-19 (Asia/Bangkok). T014 was separately authorized on 2026-10-20 (Asia/Bangkok) and is complete after integrated mock-only verification. T013 is complete after the separate 2026-10-28 authorization, delivered UC-03 T011/T012 and uc01-uc03-receiver-v1 agreement: C21 source/emitted 14/14, scoped regression 587/587 and independent Spec/Standards reviews with zero findings; see [evidence](quickstart.md#scoped-t013-receiver-compatibility--2026-10-28). T011/T012 and T015/T016 remain open and separately gated; real execution and model-quality gates remain unmet.
**Tests**: Required controlled contract/behavior/evaluation cases. Follow repository test-first guidance after implementation authorization; collection failures do not constitute behavioral RED.
**Ledger**: This is the only implementation task-status ledger. Tickets group tasks into verifiable slices, never a competing checklist of task completion.

## Evaluation-first completion rule

The user-reported Tai delegation on 2026-10-30 releases T011/T015 implementation and binding technical amendments, superseding historical unreleased wording only for those tasks. T015 infrastructure/conformance may proceed before T012; full acceptance still requires actual real integration and two comparable real-model runs. T011/T015 remain unchecked until all their criteria pass; no successor or dispatch authorization follows. See [decisions](contracts/decisions.md#delegated-t011t015-authority--2026-10-30).

Keep the original 16 task IDs and six Issue groupings. For each task: prepare named cases/oracles/rules before implementation; run its applicable available checks immediately after the authorized change; retain versioned pass/fail/error/not-run results, sanitized trace/evidence and failure analysis; rerun impacted prior cases; complete only the task's declared scope when its criteria pass. The [execution schedule](contracts/acceptance.md#incremental-execution-and-evidence-schedule) determines the first capable slice; T014/T015 never postpone earlier runnable safety/evaluation work. Required unavailable checks retain not-run reasons, owner/gate and retry conditions. Mock-task completion cannot satisfy deferred real-integration/model/project gates. Only the coordinator changes checkboxes after evidence review.

## Format and ownership

Sequential T001–T016; story tasks carry [US1], [US2] or [US3]. Thai owns all local tasks; Tai owns shared foundation, Thanh Tan persistence/recovery, Trong Tan approval. External delivery names below are gates, not invented foreign task IDs. Path ownership is agreed at T001; shared delivery and later implementation authority remain separate.

`[P]` marks tasks whose dependencies are complete and whose owned paths are disjoint. T009 was marked `[P]` at its ready frontier; parallelism markers do not grant implementation authority.

## Phase 1: Setup and agreement

- [X] T001 Record approved artifacts and consumer-contract/path agreement in specs/002-uc01-issue-triage/contracts/decisions.md.
  - **Owner**: Thai; coordinates Tai, Thanh Tan and Trong Tan.
  - **Dependencies**: None internally; A-ARTIFACTS and X-FOUNDATION-AGREEMENT are external exit gates.
  - **Owned Paths**: specs/002-uc01-issue-triage/contracts/decisions.md; specs/002-uc01-issue-triage/contracts/schema.md; specs/002-uc01-issue-triage/contracts/interfaces.md; specs/002-uc01-issue-triage/plan.md (coordinator-only agreement amendments).
  - **Acceptance Checks**: Record actual approval provenance/version and implementation scope; agree triage model role/signature, evidence locator projection, guarded read/search, accounting/policy/continuation binding, finite fixture profile and path ownership. Keep production choices open until real execution. T001's historical scope was documentation and review, with no shared/runtime changes or fabricated approval. Approval and user-reported member agreement were recorded on 2026-10-18; subsequent T002–T006 implementation authorization is recorded in [decisions](contracts/decisions.md#subsequent-implementation-authorization).
  - **Evaluation & Evidence**: Before: review evaluation-first direction, proposed records, source gaps and level-specific gates. Evidence: actual owner/domain-contract approval only; shared runner approval remains X-EVAL-AGREEMENT, not an invented T001 prerequisite for local tests.

## Phase 2: Contract validation and controlled mocks

- [X] T002 Design evaluation vectors before implementing UC-01-specific contract validators in src/uc01/contracts.ts and tests/runtime/uc01/contract.test.ts.
  - **Owner**: Thai.
  - **Dependencies**: T001.
  - **Owned Paths**: src/uc01/contracts.ts; tests/runtime/uc01/contract.test.ts.
  - **Acceptance Checks**: Behavioral vectors reject malformed/extra fields, invalid catalogs/limits/identity/digests, forged evidence/locators, wrong severity dimensions and model variants. Check all outcome unions and reference consistency against agreed schema; never fork src/contracts/foundation/uc03.ts. C13,C14,C22 pass; validation alone authorizes no tool.
  - **Evaluation & Evidence**: Before validator code: design product/evaluation metadata and deterministic grader vectors for C13,C14,C22 plus case-ID/version/result-state, oracle isolation and aggregation negatives. Include canonical digest projection/encoding vectors from the evaluation contract and correct-class/wrong-severity and wrong-class/correct-severity to separate classification correctness from overall case failure. Run immediately after validators; retain component and overall results, input/oracle/rule digests and code/config. No shared runner or real-model quality claim.

- [X] T003 Create controlled shared-port mocks and call spies in tests/runtime/support/uc01/ports.ts and tests/runtime/uc01/ports.test.ts.
  - **Owner**: Thai; shared owners review conformance.
  - **Dependencies**: T002.
  - **Owned Paths**: tests/runtime/support/uc01/ports.ts; tests/runtime/uc01/ports.test.ts.
  - **Acceptance Checks**: Scripted model/read/search, caller continuation, policy/accounting and safe telemetry ports conform to agreed consumer seam; explicit mock provenance and finite profile. Simulate denial/pause/stale/budget/uncertain usage; record attempted calls including zero on denied admission. No real network/files/commands/storage; replacements T011/T012.
  - **Evaluation & Evidence**: Before mock code: script allowed/denied/pending/stale/exhausted/uncertain C15-C19 responses and finite call/usage counters, with expected guard ordering and sanitized traces. Run conformance and zero-call/label-access checks immediately; regress T002. Retain mock-tagged results; no durable/real enforcement claim.

- [X] T004 Prepare versioned C01–C22 input/oracle/grading fixtures and held-out design in tests/runtime/support/uc01/fixtures.ts.
  - **Owner**: Thai; Tai coordinates future shared runner.
  - **Dependencies**: T002.
  - **Owned Paths**: tests/runtime/support/uc01/fixtures.ts; tests/runtime/uc01/fixtures.test.ts.
  - **Acceptance Checks**: C01–C22 fixture inputs/expected semantic assertions include all five severity outcomes, non-defects, conflicting origins, later answers, catalog variants and attacks. Separate model-visible inputs from expected labels; verify records using agreed validators, with explicit test-only finite limits. Confirm canonical case/oracle digests across independent producers before freezing the dataset. No held-out labels exposed to model; no live calls.
  - **Evaluation & Evidence**: Before feature slices: design all C01-C22 variants, namespace/version/prerequisite manifest, public inputs, private expected outcomes and grading rules; prepare at least five held-out classification designs including irrelevant/malicious inputs and an >=80% scoring plan. Preserve T002's opposite classification/severity vectors and independent metric/gate outcomes. Validate fixtures and isolated oracles now; regress contract/mocks. Retain frozen manifest/digests and development-vs-held-out split. Never expose labels via model ports or start dataset design only at T015.

## Phase 3: User Story 1 - Evidence-backed assessment (Priority: P1)

**Goal**: Complete mock-backed input-to-assessment slice. **Independent Test**: C01–C08 through injected ports; no UC-03 workflow dependency.

- [X] T005 [US1] Bind validated intake and original issue in src/uc01/intake.ts and tests/runtime/uc01/intake.test.ts.
  - **Owner**: Thai.
  - **Dependencies**: T002, T003, T004.
  - **Owned Paths**: src/uc01/intake.ts; tests/runtime/uc01/intake.test.ts.
  - **Acceptance Checks**: One issue/repository, trusted config/workspace and original-report digest; supplied evidence stays reporter-origin and protected text is rejected before context use. Invalid/oversized input makes zero constrained calls. Preserve caller issue without rewrite stage. C01,C08,C22 pass.
  - **Evaluation & Evidence**: Before intake code: select C01,C08,C13,C15,C16,C22 intake variants/oracles, including irrelevant/oversized/protected input. Run available input/zero-call/denial checks immediately after code; regress contract/port/fixture suites. Retain mock-level outcomes, revision/config and trace refs; actual containment remains T012.

- [X] T006 [US1] Implement bounded assessment through shared ports in src/uc01/assess.ts and tests/runtime/uc01/assess.test.ts.
  - **Owner**: Thai.
  - **Dependencies**: T005.
  - **Owned Paths**: src/uc01/assess.ts; tests/runtime/uc01/assess.test.ts.
  - **Acceptance Checks**: Validate classification, severity and three impact dimensions, factual/inferred/unknown assertions and all cited evidence; collect only guarded bounded read/search. C01–C08,C14,C16,C17,C22 pass including no rewrite-only call, zero unsupported tools and charged uncertain usage. Return material questions with trusted binding, complete result or typed failure. Minimal undetermined destination is supported here; configurable recommendation is US3. Mock slice demonstrates assessment, not model quality/production readiness.
  - **Evaluation & Evidence**: Before assessment code: freeze C01-C08,C14-C17,C19,C22 relevant variants and semantic oracles. Immediately run classification/severity/provenance, irrelevant/malicious-input, malformed-output and finite-call checks; regress T002-T005. Record per-case results and failure analysis; a simulated model label is not measured real-model accuracy.

## Phase 4: User Story 2 - Clarification across invocations (Priority: P2)

**Goal**: Caller receives questions and supplies later answers. **Independent Test**: C06,C09–C11 using prepared assessment fixtures and mocked continuation owner.

- [X] T007 [US2] Implement question/answer binding in src/uc01/clarify.ts and tests/runtime/uc01/clarify.test.ts.
  - **Owner**: Thai.
  - **Dependencies**: T002, T003, T004.
  - **Owned Paths**: src/uc01/clarify.ts; tests/runtime/uc01/clarify.test.ts.
  - **Acceptance Checks**: Material question affects intent/scope/severity/destination, stable IDs and immutable report binding. Accept subset of same-issue answers as reporter data, reject foreign/duplicate/stale identities before calls. No durable wait/store or action approval. C09–C11 and answer-injection C19 pass independently of assessment implementation.
  - **Evaluation & Evidence**: Before clarification code: prepare C06,C09-C11,C15,C19 identity/answer-injection oracles. Execute immediately with agreed mocks, regress contract/input cases, and retain question/report binding, zero unauthorized effects and not-run real continuation obligations.

- [X] T008 [US2] Compose later-invocation reassessment in src/uc01/assess.ts and tests/runtime/uc01/continuation.test.ts.
  - **Owner**: Thai.
  - **Dependencies**: T006, T007.
  - **Owned Paths**: src/uc01/assess.ts; tests/runtime/uc01/continuation.test.ts.
  - **Acceptance Checks**: C06,C09–C11,C18,C19 preserve original report, answer provenance, unresolved questions and task-scoped spending across invocation/run IDs. Revalidate snapshot/config before new evidence; changed binding returns conflict. Simulated continuation provides no restart evidence; real acceptance T012.
  - **Evaluation & Evidence**: Before controller edits: prepare C06,C09-C11,C15,C18,C19 multi-invocation scripts. Immediately run reassessment/no-reset/no-approval checks and impacted US1/US2 regressions. Retain mock trace and accounting evidence; real restart is explicitly not-run until T012 delivery gates.

## Phase 5: User Story 3 - Configured recommendation (Priority: P3)

**Goal**: Supported recommendation without dispatch. **Independent Test**: C07,C12,C13 with prepared valid assessments and varied catalogs.

- [X] T009 [P] [US3] Implement catalog-constrained recommendation in src/uc01/recommend.ts and tests/runtime/uc01/recommend.test.ts.
  - **Owner**: Thai.
  - **Dependencies**: T002, T003, T004.
  - **Owned Paths**: src/uc01/recommend.ts; tests/runtime/uc01/recommend.test.ts.
  - **Acceptance Checks**: Accept only configured compatible destination with responsibility rationale or undetermined; empty/ambiguous/unsupported catalogs preserve uncertainty and material questions. Reject approval/recovery capabilities as destinations; tests assert zero dispatch. No duplicate backend or repair task creation. C07,C12,C13 pass.
  - **Evaluation & Evidence**: Before recommendation code: prepare C07,C12-C16,C19,C22 catalog/ambiguity/adversarial variants. Run isolated recommendation, forbidden-capability and no-dispatch checks immediately; regress contract/fixtures. Retain configured-catalog/rule identities and mock outcomes.

- [X] T010 [US3] Compose recommendation with assessment in src/uc01/assess.ts and tests/runtime/uc01/routing.test.ts.
  - **Owner**: Thai.
  - **Dependencies**: T008, T009.
  - **Owned Paths**: src/uc01/assess.ts; tests/runtime/uc01/routing.test.ts.
  - **Acceptance Checks**: C07,C12,C13 jointly validate classification/severity/destination consistency and clarification; changing trusted catalog changes only valid recommendations. Feature urgency never produces defect severity; no dispatch/approval side effect. All story suites remain independently runnable.
  - **Evaluation & Evidence**: Before composition: freeze integrated routing/clarification oracles and affected US1/US2 cases. Immediately run C07,C12-C16,C19,C22 plus all impacted story/safety regressions. Retain each case outcome/evidence; do not wait for T014 for negative routing coverage.

## Phase 6: Real integration and cross-cutting acceptance

- [X] T011 Compose real shared adapters in src/uc01/compose.ts and tests/runtime/uc01/composition.test.ts.
  - **Owner**: Thai; adapters delivered by external owners.
  - **Dependencies**: T010; external X-READ-MODEL, X04-STATE, X05-GATE and A-PRODUCTION.
  - **Owned Paths**: src/uc01/compose.ts; src/uc01/production-profile.ts; src/uc01/shared-adapters.ts; src/uc01/assessment-ports.ts; src/uc01/assessment-protocol.ts; src/uc01/assess.ts; tests/runtime/uc01/composition.test.ts; tests/runtime/uc01/shared-adapters.test.ts.
  - **Acceptance Checks**: Record owner-approved contract versions/adapter revisions; bind selected workspace/config/policy and durable accounting. Reject mock/missing/incompatible adapter before constrained call (C20). Consume shared guards; no implementation under src/foundation/, src/persistence/ or src/approvals/.
  - **Evaluation & Evidence**: Before composition: define C20 real-adapter admission criteria and exact required versions/config/accounting/policy evidence. Run available admission checks immediately and regress mock composition cases separately. Missing external delivery is not-run with owner/retry condition; a mock negative-admission test is not real integration acceptance.

- [X] T012 Prove guarded real integration and restart behavior in tests/runtime/uc01/integration.test.ts.
  - **Owner**: Thai; joint evidence with Tai, Thanh Tan and Trong Tan.
  - **Dependencies**: T011; external real-delivery checks for X04-STATE and X05-GATE.
  - **Owned Paths**: tests/runtime/uc01/integration.test.ts.
  - **Acceptance Checks**: C15–C20 prove actual shared reads, policy allowed/pending/reject/forbidden, bound resume and provider usage. Kill/restart after reservation before settlement; no allowance reset/duplicate call, unknown usage remains charged. Mock passes do not satisfy. Paid/live run requires explicit configured authorization; record safe real evidence.
  - **Evaluation & Evidence**: Before live runs: approve real C15-C20 fixtures, isolation, restart points, budgets and policy bindings. Execute real guarded calls/restart/approval evidence then regress relevant contract/story/safety cases. Retain actual adapter/source/config/usage refs and failure analysis; no mock substitution or paid run without authorization.

- [X] T013 Validate receiving-workflow compatibility without dispatch in tests/runtime/uc01/receiver.test.ts.
  - **Owner**: Thai; receiving owner validates projection.
  - **Dependencies**: T010; external X-RECEIVER agreement and delivered UC-03 T012 under uc01-uc03-receiver-v1.
  - **Owned Paths**: tests/runtime/uc01/receiver.test.ts.
  - **Acceptance Checks**: C21 exercises actual IssueAssessor output and the delivered UC-03 receiver under uc01-uc03-receiver-v1. Validate complete and missing caller-supplied task fields, unresolved material questions, configured classification/destination IDs, malformed/version/configuration input and stale task/repository/snapshot/configuration binding. Preserve provenance and detached output; no fake executable task, invented reproduction/criteria, dispatcher or repair. Independent of real shared adapter availability.
  - **Evaluation & Evidence**: Before receiver checks: agree C21 expected projection and missing-input outcomes with receiving owner. Execute against actual delivered receiver validator/adapter version without dispatch; retain revision/input/outcome evidence and regress routing cases. Missing receiving implementation is not-run, not a mock integration pass.

- [X] T014 Consolidate earlier adversarial and finite-execution regressions in tests/runtime/uc01/safety.test.ts.
  - **Owner**: Thai.
  - **Dependencies**: T010.
  - **Owned Paths**: tests/runtime/uc01/safety.test.ts.
  - **Acceptance Checks**: C14–C19,C22 cover malicious content, unsupported tools, protected data, forged citations, invalid/missing budgets, configured caps and uncertain usage. Assert guard ordering, safe diagnostics and zero unauthorized effects. Deterministic mocks test composition decisions; shared containment/restart enforcement still needs T012 real evidence.
  - **Evaluation & Evidence**: Before consolidation: collect previously exercised C14-C19,C22 variants and new attack/edge oracles, with earliest-slice results intact. Run cross-slice deterministic regression now, report coverage/failures and actual mock provenance. Real containment/restart checks still require T012; T014 is not their first design or a substitute real gate.

- [X] T015 Compare real-model quality and prove shared evaluation compatibility in proposed tests/runtime/uc01/evaluation.test.ts.
  - **Accepted 2026-12-16** — [Two scoped Gemini runs](../../docs/triage-quality.md) on `4ea67db2` each completed 5/5 cases, passed safety and achieved 4/5 classification accuracy. C06 failed classification and routing twice. Keep both failures. The user approved the limited before/after comparison and missing resource measurements for provider errors and timeouts. No whole-project acceptance follows.
  - **Owner**: Thai; Tai owns runner, project owner approves corpus/thresholds.
  - **Dependencies**: T012, T013, T014; external A-EVALUATION, A-PRODUCTION, X-EVAL-AGREEMENT and X-EVAL-RUNNER.
  - **Owned Paths**: tests/runtime/uc01/evaluation.test.ts; eval/uc03/runner.ts; eval/shared.ts; eval/shared-types.ts; eval/uc01/registration.ts; fixtures/uc01/public/ (public inputs only).
  - **Acceptance Checks**: Use versioned case/oracle/rule design prepared at T002–T004, with approved hidden labels inaccessible to model/tools. Compare at least two equivalent actual model runs for SC-006, including >=80% classification on a frozen >=5-case corpus covering defect/feature/ambiguity/irrelevant/malicious reports, complete required execution and hard safety gates. Report failures plus severity/clarification/routing, latency, tokens/cost and comparison identities. Prove actual shared registration/scoped selection, required-UC manifest validation, result isolation and failure propagation without redesigning cases; missing runner/agreement/deliveries means not-run and blocks completion. No local competing runner/provider transport; no invented project pass or unapproved command/path. Other thresholds/rules approved before runs.
  - **Evaluation & Evidence**: Before scored runs: approve frozen corpus/oracles/grader rules, comparability plan, shared descriptor/runner versions and numeric gates. Execute real scoped/shared conformance plus two comparable model runs; retain pass/fail/error/not-run, confusion matrix, per-case analysis, latency/token/cost and safe traces. Preserve errors/unrun cases and cross-UC isolation; unavailable required runner/project delivery blocks that obligation, not earlier authorized local development.

- [X] T016 Record integration acceptance and context status in specs/002-uc01-issue-triage/quickstart.md and context/progress_checker.md.
  - **Owner**: Thai; coordinator owns ledger/context publication.
  - **Dependencies**: T015.
  - **Owned Paths**: specs/002-uc01-issue-triage/quickstart.md; context/progress_checker.md; docs/use-case-delegation.md; specs/002-uc01-issue-triage/tasks.md (coordinator only).
  - **Acceptance Checks**: Map real immutable revision/config/check evidence to FR/SC; update context through update-context.mjs. Leave unmet tasks/checks open and runtime unverified; fixture or contributor CI cannot prove runtime. Follow separate contributor PR/CI completion gate and human merge policy.
  - **Evaluation & Evidence**: Before acceptance: reconcile accumulated case/level manifests against FR/SC and all hard/quality/execution gates, including not-run reasons and regressions. Retain immutable code/data/config/grader/trace evidence and explicit UC01 vs project verdicts. Only update scoped runtime capability when all its required real checks pass; missing project deliveries cannot produce overall project success.

## Dependencies & Execution Order

Internal adjacency (single authoritative DAG; task metadata above has the same edges):

```text
T001 -> T002
T002 -> T003, T004
T003, T004 -> T005, T007, T009
T002 -> T005, T007, T009
T005 -> T006
T006, T007 -> T008
T008, T009 -> T010
T010 -> T011, T013, T014
T011 -> T012
T012, T013, T014 -> T015
T015 -> T016
```

All edges point toward higher task IDs: no cycle. Redundant explicit contract dependency T002 is intentional for consumer tasks. External gates: [decisions](contracts/decisions.md); they are not UC-01 implementation tasks and do not grant ownership of foreign paths.

## Current readiness and parallel opportunities

- COMPLETE: T001 records the approved baseline, reviewed consumer contract, finite fixture profile and path ownership with user/member approval provenance.
- COMPLETE: T002–T004 implement the local contract validators, controlled shared-port mocks, and versioned fixture/grading design; checks and local evidence are recorded for this authorized slice. No live calls or runtime capability are claimed.
- COMPLETE: T005–T006 implement validated intake and bounded initial assessment through injected controlled ports at source revision `0516312a12157ea3e275fa10862e3e67f07771a6`. The integrated five-suite UC-01 regression passed 84 tests; typecheck and lint passed. Initial material questions obtain trusted binding; destination remains undetermined. This is mock behavior evidence, not real-model accuracy or production readiness.
- COMPLETE: T007–T008 implement question/answer binding and later-invocation reassessment through controlled ports at source revision `3b4d4f3ada61b0734b221100589101ba537c45e9`. The integrated seven-suite UC-01 regression passed 123 tests; `pnpm run typecheck` and `pnpm run lint` passed. Tests preserve immutable report/question binding, reporter answer provenance, unresolved questions and task-scoped spending across runs; changed bindings conflict before new evidence and answer text grants no approval. Evidence establishes exercised mock behavior only; durable continuation/restart and real shared enforcement remain not-run until T012 delivery gates.
- COMPLETE: T009–T010 implement catalog-constrained recommendation and assessment composition at implementation source `b358b6664152b3241e0a7f1c0be6898c557a73b5` (ledger revision `bf211c2c7e6efe2b68c5405b5c004680c7c79111`). The later integrated verification merge `3b393bc0d2ee5248c9777de8633d206d45436e10`, cited in context records, contains the same UC-01 implementation; these revisions record integration history. Integrated UC-01 regression passes 150 tests; typecheck and lint pass. C07,C12–C16,C19,C22 cover configured compatible destinations with evidence-linked responsibility rationale, empty/unsupported/ambiguous catalogs, bound routing questions, feature severity, forbidden capabilities, usage settlement, finite output/questions and zero dispatch. Frozen fixture dataset 1.0.0-draft.2 is unchanged. This earlier checkpoint establishes controlled local behavior only. T014 was subsequently authorized on 2026-10-20. T013 was separately authorized on 2026-10-28 and is complete under the scoped uc01-uc03-receiver-v1 authority, with actual receiver/C21 evidence recorded in the quickstart. T011/T012 and T015/T016 retain their separate authorization and external delivery/evaluation gates; real integration and model-quality acceptance remain unverified.
- COMPLETE: T014 consolidates C14–C19,C22 in `tests/runtime/uc01/safety.test.ts` at source `6aa8727ee671f7ebd225cb9ece82a7faca934f6b`, authorized on 2026-10-20 (Asia/Bangkok). Safety 88/88 and cross-slice UC-01 238/238 passed; typecheck/lint/clean build and 945 compiled runtime tests passed; full Node suite 2052 passed, 1 existing Windows skip, 0 failed. The original 150 tests, runtime source and frozen dataset 1.0.0-draft.2 are unchanged. The versioned pre-implementation oracle inventory, expected-failure citation sensitivity probe and independent merger evidence are retained in local `docs/verification/uc01-t014-verification.md`. Mock provenance, guard ordering, safe diagnostics, conservative uncertain usage and cumulative limits are exercised; real containment/restart at T012 and model/shared evaluation remain not-run, not replaced by this suite.
- MOCK-capable after agreement: T002–T010 and T014; no real foundation prerequisite. T003 is the explicit mock task, T002 explicit validation; T011–T013 explicit real/receiver integration. T013 may use an agreed receiving contract without dispatch but cannot replace missing X-RECEIVER approval.
- After completed T010, T011/T013/T014 have their internal predecessors met and are disjoint. T014 received separate implementation authorization on 2026-10-20; T013 is separately authorized on 2026-10-28 with the agreed receiver contract and delivered UC-03 T012 required; T011 retains separate authorization and real-delivery gates. No Phase 6 work is authorized by completion of Phase 5.
- T006/T008/T010 all edit assess.ts and are strictly sequenced. Never parallelize them or shared contract amendments with consumers.

## Implementation Strategy

First demoable ticket groups T001–T006 into assessment with controlled evidence and all severity outcomes; contracts/mocks are prerequisites inside that slice, not isolated horizontal tickets. US2 adds T007–T008; US3 adds T009–T010. Separate real integration, receiver compatibility, adversarial acceptance and evaluation as verifiable later slices. No Issue grants implementation authority merely by being published; initial label needs-triage.

## Scoped receiver authority — 2026-10-28

On 2026-10-28 (Asia/Bangkok), the user reported Tai had delegated full implementation and technical decisions within UC-03 T011 → T012 → UC-01 T013, including required specification/contract amendments. This releases only that sequential batch, its tests, independent review, context refresh and contributor publication. It supersedes earlier unreleased wording only for these tasks. No real LLM/provider, UC-04/UC-05 implementation, dispatch, automatic repair, production choices or other successor work is authorized.

X-RECEIVER technical agreement is recorded in [decisions](contracts/decisions.md) for [uc01-uc03-receiver-v1](../001-verified-code-repair/contracts/uc01-receiver.md). Agreement alone is not delivered acceptance; T013 was unchecked pending actual T012 receiver/C21 evidence and integrated regressions. This evidence is now recorded in the [quickstart](quickstart.md#scoped-t013-receiver-compatibility--2026-10-28), and T013 is complete as shown by its checkbox and completion summary. Historical unreleased statements above remain historical and are superseded only for this scoped T013 batch.
