# Tasks: Evidence-backed repository questions

**Input**: [spec](spec.md), [plan](plan.md), [research](research.md), [data model](data-model.md), [contracts](contracts/decisions.md).
**Authorization**: Scoped implementation releases are recorded in [decisions](contracts/decisions.md), including the 2026-11-22 T007–T010 and 2026-11-26 T011–T012 source/controlled releases. Checked tasks record accepted evidence, not successor authorization. External G-LIVE/G-QUALITY prerequisites are not waived by controlled checks.
**Tests**: Explicitly required by user; exercise behavior and authority boundaries, not mirror implementation. Contributor batches require registered merger verification and end-of-batch review under the existing workflow when implementation is released.

## Phase 1: Setup

- [X] T001 Freeze question contracts/validators and schema versions in src/contracts/questions/contracts.ts and src/contracts/questions/validation.ts with contract vectors in tests/runtime/contract/questions.test.ts.
  - **Dependencies**: None; external G-IMPLEMENT required.
  - **Acceptance**: All contract shapes including retrieval represented; malformed IDs/ranges/limits/decisions/usage rejected; no repair schema change.
- [X] T002 Build deterministic disposable Python repository trees and scripted model support in tests/runtime/support/questions/fixtures.ts and tests/runtime/support/questions/scripted-model.ts.
  - **Dependencies**: T001.
  - **Acceptance**: ~1k/~10k/~30k size bands, late definition, three-file flow, docs/config/tests, canaries and isolated target roots; Python never executed; judging data not copied into target.

## Phase 2: Foundational prerequisites

- [X] T003 Add bounded line spans, match-centered literal search, paged directory access and work/deadline-aware filesystem operations in src/foundation/repository-types.ts, src/foundation/repository-read.ts, src/foundation/repository-tools.ts and src/foundation/host-filesystem-port.ts; cover old/new behavior in tests/runtime/unit/question-repository.test.ts and tests/runtime/unit/repository-tools.test.ts.
  - **Dependencies**: T001, T002.
  - **Acceptance**: repository-tools contract vectors pass; legacy signatures/results retained; guards run, no unbounded directory/digest traversal or unguarded file reopen; unknown adapter capabilities denied before use. Validate immutable snapshot/manifest admission and expected file bytes, including ABA mutation, mutation during acquisition and corrupt manifest tests. Mandatory baseline/regression on existing repository/guard/filesystem suites.
- [X] T004 Implement Q&A-only repository adapter and binding validation in src/questions/repository.ts with root-isolation/denial/revision tests in tests/runtime/unit/question-repository.test.ts.
  - **Dependencies**: T003.
  - **Acceptance**: Only four read/binding operations exposed; host bindings immutable; cursor forgery/staleness denied; no patch/command/tool escape.
- [X] T005 Implement cumulative reservations, scan/call/byte/time/token/cost accounting and cancellation in src/questions/budget.ts with tests/runtime/unit/question-budget.test.ts.
  - **Dependencies**: T001, T002.
  - **Acceptance**: Invalid config denies before IO, including missing retrieval limits; finite worst-case reservations including snapshot admission; exact settlement/uncertain hold; follow-ups retain ledger; each costly loop charged; late responses ignored. Exact-boundary tests show zero final IO after exhaustion; no source-bearing result without admitted final validation.
- [X] T006 Implement issued-span registry, citation validation and safe presentation in src/questions/evidence.ts and src/questions/presentation.ts with tests/runtime/unit/question-evidence.test.ts.
  - **Dependencies**: T004, T005.
  - **Acceptance**: Verify safe path:Lstart-Lend rendering; reject unread/forged/copied/wrong-task/wrong-revision citations; full-line coverage and expected snapshot byte digests; final protection checks; no raw trace body leaks; final binding recheck only within admitted remaining budget, otherwise claim-free fallback.

**Round2 correction accepted (2026-11-23)**: All12 additional user-supplied review findings were valid at324e5b36 and corrected. Independent current-candidate acceptance below supersedes the correction hold; original criteria and historical receipts are preserved. Successor/live scope remains gated.

**Round2 model gate**: Independent merger `/root/merger_resume` under owner `rag-r2-merger` accepted `6c021edd36354e9b6160b38ab9a993ba3c77bd93`: all9model criteria (3task +6supplied findings), source/fresh emitted147/147 each, independent33/33 each and one intended deadline mutation kill/restored33. Receipt `.agent-work/2026-11-22/rag-question-investigation-resume/round2/merger/r2-model-6c021edd-verdict.json`. At that checkpoint T007 corrections were accepted while graph/final gates remained open; the round2 batch verdict below supersedes that status.

## Phase 3: User Story 1 — Answer with evidence (P1, MVP)

**Goal**: Useful source-grounded answers without implementation names.
**Independent test**: Known symbol, late definition, three-file paraphrase and architecture cases with controlled decisions; later live quality evaluated separately.

- [X] T007 [US1] Add question model protocol validation and host transport/accounting composition in src/questions/model.ts with malformed output/usage tests in tests/runtime/contract/questions.test.ts.
  - **Dependencies**: T005, T006.
  - **Review correction accepted**: CodeRabbit CR12/CR13 were independently reproduced before repair. Final candidate `1ba4a3033db8f40e23f3a53749430b4d2426f01b` closes the retained ledger on compiler cancellation, charges active compilation time and releases known-zero-dispatch provider allowance while preserving actual uncertain holds. The selected batch acceptance below records the current criterion-bound verdict; earlier failure/passing receipts remain historical.
  - **Acceptance**: No fake repair state, no secrets/model-selected authority; deterministic request compiler with exact/certified upper bound includes system/tool/serialization overhead before reservation/dispatch. Accumulated-evidence and mandatory-context overflow tests show fitting selection or claim-free context-limit with zero provider calls; transport output cap enforced. Finite reservations/denied unknown accounting; scripted transport/counter clearly controlled.
  - **Evidence**: Independent merger `/root/merger` accepted `8b47eeee3fc0a35fc667c886803331bfb589a8bb` on 2026-11-22. Source/fresh emitted contract suites 37/37 each; independent model probes 7/7 each; typecheck/build/scoped lint/format passed. Candidate-bound local receipt: `.agent-work/2026-11-22/rag-question-investigation/merger/T007-verdict-8b47eeee.json`. Controlled protocol evidence only; G-LIVE/G-QUALITY remain gated.
  - **Correction evidence**: Independent merger `/root/merger_resume` accepted `52ec08904adfb80dc774813bbd607bd6a8d4abe2` on 2026-11-23: source/fresh emitted focused suites 118/118 each and independent model/task-clock/CodeRabbit probes 22/22 each; all three T007 criteria passed. Nonbillable compilation now consumes active task time before provider reservation, correcting the STD-001/SPEC-001 reproducer; sparse context, exact roles, serialized conversation size, optional observation fitting and settled usage are covered. Local receipt: `.agent-work/2026-11-22/rag-question-investigation-resume/merger/implementation-52ec0890-verdict.json`. Historical receipts remain unchanged. At that checkpoint, dependent graph corrections and final batch acceptance were pending; the selected batch verdict below supersedes that status.
- [X] T008 [US1] Compose sequential LangGraph investigation and final delivery in src/questions/graph.ts with tests/runtime/integration/question-runtime.test.ts.
  - **Dependencies**: T007, T023.
  - **Correction evidence**: Independent merger `/root/merger_resume` verified `6efa1c0554c72450ec8b9c7f97040bbe182f6070` on 2026-11-23: source/fresh emitted 134/134 each and independent graph/stop/adversarial/CodeRabbit probes 31/31 each; all four T008 criteria passed. Retained terminal causes, bounded uncovered definition reads, confirmed literal hit coordinates, cursor-preserving navigation truncation and complete serialized answer caps are covered. The first independent wrong-column fixture was structurally invalid; its failed logs remain retained alongside the approved fixture-only correction. Local receipt: `.agent-work/2026-11-22/rag-question-investigation-resume/merger/implementation-6efa1c05-corrected-probe-verdict.json`. At that checkpoint, batch acceptance awaited the newly reported T007 cancellation/predispatch corrections; the selected batch verdict below records their later acceptance.
  - **Acceptance**: Search/read/navigation decisions can reach late/cross-file evidence; long-definition expansion follows original-definition links with bounded guarded reads and leaves ranked results unchanged; final claims cited; drift rechecked; unknown tools fail without execution; graph loops bounded by domain counters.
  - **Evidence**: Independent merger `/root/merger` accepted `a06ed792dca73405a8cf297f0efc94d84ea3281f` on 2026-11-22. Graph source 8/8, fresh emitted graph/model/evidence/retrieval group 88/88 and independent graph probes 6/6 per layout passed; typecheck/build/scoped lint/format passed. The source sandbox group retained one SQLite failure (87/88); the unchanged exact test passed with elevated access (1/1), as did the emitted group. Local receipt: `.agent-work/2026-11-22/rag-question-investigation/merger/T008-a06ed792-verdict.json`. Controlled investigation only; sessions, host absence delivery and live quality remain separate.

## Phase 4: User Story 2 — Clarify and stop honestly (P1)

**Goal**: Appropriate clarification/uncertainty, no invented goals or activity after stop.
**Independent test**: Ambiguous question/clear control, unsupported premise/author intent, malicious source, write request and exhaustion/cancellation.

- [X] T009 [US2] Add clarification, insufficient-evidence, blocked, stale, exhausted and cancelled transitions to src/questions/graph.ts and safe results to src/questions/presentation.ts with tests/runtime/integration/question-runtime.test.ts.
  - **Dependencies**: T008.
  - **Acceptance**: Typed outcomes, no partial-search absence claims, cap stops new clarification, waits without background calls, invalid output never delivered as answer; no model retry after exhausted/denied/unknown usage. Exhausted/deadline/cancelled/stale/unknown-accounting/context-limit outcomes contain no source claims/citations and zero post-limit IO.
  - **Evidence**: Independent merger `/root/merger` accepted repaired candidate `a27fb09ef2ea09539a7b7ecb45aa51501258749d` on 2026-11-22. Source/fresh emitted graph/model/evidence group 75/75 each (23 graph journeys), independent stop/model probes 21/21 each, typecheck/build/scoped lint/format passed. RAG-T009-001 first failed both layouts at `069179e6` (provider sent after synchronous compilation crossed caller deadline); the single correction adds host epoch-deadline checks after compilation/reservation and immediately before transport, independently verified with zero sends. Local passing receipt: `.agent-work/2026-11-22/rag-question-investigation/merger/T009-a27fb09e-verdict.json`; the earlier failure remains retained. Controlled outcomes only; continuation/session lifecycle remains T011–T012.
- [X] T010 [US2] Add adversarial and clarification behavior fixtures in tests/runtime/support/questions/scripted-model.ts and acceptance vectors in tests/runtime/integration/question-runtime.test.ts.
  - **Dependencies**: T009.
  - **Acceptance**: Expected choices are judgeable for clear/ambiguous controls; cannot access mutation/execution through injected instructions; canaries absent from model-visible evidence/final results/logs.
  - **Evidence**: Independent resumed merger `/root/merger_resume` accepted `b11412edb430eda203656ddff08407c3b3843305` on 2026-11-22 after integrating current development. Focused source/fresh emitted graph/model/evidence/legacy-fixture group 89/89 each (28 graph journeys), independent adversarial probes 4/4 each, typecheck/build/scoped lint/format passed. Host-only choice rationales, two actual recovery referents, zero execute/patch effects, unchanged target and whole-file/final canary isolation were inspected. Local receipt: `.agent-work/2026-11-22/rag-question-investigation-resume/merger/T010-b11412ed-verdict.json`. Scripts establish controlled routing/isolation, not real-model semantic quality; final batch review, CI and contributor publication remain separate gates.

**Selected T007–T010 batch acceptance (2026-11-23)**: Independent merger `/root/merger_resume` verified all 13 criteria at `1ba4a3033db8f40e23f3a53749430b4d2426f01b`: focused source/fresh emitted 141/141 each; independent public-boundary probes 57/57 each; 4 isolated faults killed by their intended behavioral assertions, then source hashes and the restored baseline verified. Typecheck/build/scoped lint/format passed. Existing CodeRabbit findings were validated and corrected, including the minor review-body accounting comment; one invalid independent search fixture was corrected without changing its assertions, retaining the failed evidence. Candidate-bound local receipt: `.agent-work/2026-11-22/rag-question-investigation-resume/merger/batch-1ba4a303-verdict.json`. Evidence remains source/controlled; final two-axis review, context refresh, exact-head CI and linked-PR contributor completion are separate gates. Sessions, scoped absence delivery, real provider/owner composition and semantic/embedding-quality acceptance remain gated.

**Round2 selected-batch acceptance (2026-11-23)**: Independent merger `/root/merger_resume`, registered owner `rag-r2-merger`, accepted `0854d61316b4b9fe0c7be166821e149f5b6033c6` against25criteria (13task groups +12supplied review findings). Focused source/fresh emitted 166/166 each; independent public-boundary probes 75/75 each; 4 isolated intended faults killed, then source hashes and the restored baseline verified. Runtime controls cover skip-free list/search continuation, canonical directory scope, logarithmic escaped-prefix fitting, simultaneous cancellation/expiry, provider attempt observation, synchronous compiler deadlines, single-read normalized inputs, fresh evidence admission and accounting precedence. The creation API documentation handles its discriminated result. Approved fixture changes replace oldest-first admission and skipped-suffix cursor oracles while preserving selected-span issuance order, all other safety assertions and historical failures. Local criterion receipt: `.agent-work/2026-11-22/rag-question-investigation-resume/round2/merger/r2-batch-0854d613-selection-fixed-verdict.json`. Final review/context/CI/publication and app-link completion remain separate; no live quality, owner delivery, session or successor release is inferred.

## Phase 5: User Story 3 — Active-session follow-ups (P2)

**Goal**: Multiple tasks/turns without stale evidence or budget resets.
**Independent test**: Same-revision reuse, ambiguous reference, drift/rebind, switching, compaction and concurrent submissions.

- [X] T011 [US3] Implement explicit session/task/continuation lifecycle and deterministic bounded context projection in src/questions/session.ts with tests/runtime/unit/question-session.test.ts.
  - **Dependencies**: T009.
  - **Acceptance**: Explicit new task vs continuation; serialized turns; summaries retain intent but cannot mint evidence/budgets; in-memory lifetime only.
  - **Evidence**: Independent merger `/root/merger`, registered `rag-session-merger`, accepted `12896379ce0bab041bf49d6c2894642b739c51e1` on 2026-11-26: source/fresh emitted 16/16 each, including six independent public-boundary probes per layout; fresh build passed. Exact task/turn/clarification references, busy refusal without runner effects, cumulative ledger versus fresh task, charged bounded projection, mandatory-context overflow and process-local close/expiry were exercised. Local candidate-bound verdict: `.agent-work/2026-11-26/rag-active-session-followups/merger/T011-12896379-verdict.json`. Controlled lifecycle only; T012 integration and final batch/review/publication gates remain separate.
- [X] T012 [US3] Integrate continuation, re-admission, drift/repository switching and cancellation into src/questions/graph.ts and src/questions/session.ts with tests/runtime/integration/question-runtime.test.ts.
  - **Dependencies**: T011, T010.
  - **Acceptance**: Recheck/reissue source spans against admitted immutable snapshot/manifest; same-task drift preserves ledger; switch waits for cancellation/accounting reconciliation, excludes old source text; ABA/current-workspace changes cannot relabel snapshot bytes; no automatic drift loop/restart.
  - **Evidence**: Independent merger `/root/merger`, registered `rag-session-merger`, accepted the final T011–T012 runtime batch at `52708451d42aad8fa834d6466389a96eeee6bd76` on 2026-11-27 against all 11 criteria (eight task groups plus STD001/STD002/SPEC001 review corrections). Bound worker source/fresh emitted suites passed 178/178 each; independent source probes passed 19/19; the merger's fresh emitted group passed 127/127 (19 independent plus 108 focused). Three isolated turn-binding, source-re-admission and switch-accounting faults failed their intended assertions; restored baseline passed 19/19 and live source hashes remained unchanged. Repeated snapshot/final-validation admission now reserves remaining finite capacity without resetting totals. Expiry/deadline, preparation-time abort and nested-constraint snapshots passed corrected public-boundary probes; both review axes passed. Original independent fixture identity/callback/headroom failures remain retained as setup failures, not passing runs or product defects. Local verdict: `.agent-work/2026-11-26/rag-active-session-followups/merger/batch-52708451-verdict.json`. Controlled in-memory acceptance only; final context/CI/linked-PR contributor completion, T024 absence, live composition, quality and durable session recovery remain separate gates.

**Supplied review repairs accepted (2026-11-27)**: All five findings on PR #281 were reproduced and repaired at `2a8c9cec85bb8eaf996f9c848a6cd441888ba49c`; none was skipped. Independent merger `/root/cr_merger`, registered `rag-cr-merger`, accepted all 16 retained/new criteria. Source/fresh emitted worker suites passed 192/192 each; independent probes passed 36/36 per layout. Four isolated assembled-question, binding-snapshot, compaction and preparation faults failed their intended assertions; restored baseline passed 36/36 with live source unchanged. Both review axes passed. The existing 65,536-byte compiler cap is shared with pre-IO assembled-question admission; configured conversation limits, aggregate projection checks and stop precedence remain enforced. Local receipt: `.agent-work/2026-11-27/rag-session-coderabbit-fixes/merger/acceptance-2a8c9cec-verdict.json`. The independent v1 boundary fixture exceeded an unrelated retrieval-query limit; its failed runs remain setup evidence, excluded from passing results. No CodeRabbit CLI or review request was invoked. Final documentation, exact-head CI and contributor linkage remain separate gates; controlled scope and successor gates are unchanged.

## Phase 6: User Story 4 — Inspectable evaluation (P2)

**Goal**: Diagnose failures and compare finite profiles while keeping judges private.
**Independent test**: Controlled case runs, deliberately wrong semantic claim with valid citation, pending-human/not-run, isolated grading and profile comparison.

- [X] T013 [US4] Define versioned case/report schemas, 36-case development/regression inventory and explicit fixture profiles in eval/questions/types.ts and eval/questions/cases.ts with tests/runtime/contract/questions.test.ts.
  - **Dependencies**: T002.
  - **Acceptance**: Categories/counts/size distribution, retrieval resource profile and report fields from evaluation contract; no plaintext held-out material claimed private; separate evaluator-only input required.
  - **Evidence**: Independent merger `/root/merger`, registered `rag-eval-merger`, accepted `c187040d7b5440d4bc4b7746014a4b5b3cc5a9b0` on 2026-11-27. Focused source/fresh emitted contract suites passed 65/65 each; independent public-boundary probes passed 8/8 each, including actual fixture digest/span checks at all three size bands, exact profile limits, rubric isolation and report configuration/revision/turn binding. An isolated digest-binding fault failed its intended assertions; restored baseline passed 5/5 and live source remained unchanged. Local verdict: `.agent-work/2026-11-27/rag-evaluation-harness/merger/T013-c187040d-verdict.json`. Source/controlled evidence only; live/held-out/quality acceptance and successor tasks remain separate gates.
- [X] T014 [US4] Implement isolated case driver, metadata-only diagnostics and configured sanitized result artifacts in eval/questions/runner.ts with tests/runtime/integration/question-evaluation.test.ts.
  - **Dependencies**: T013, T012.
  - **Acceptance**: Case/model/config/repo bindings; no grading data to model; compliant artifact policy required; canary logs tests; controlled vs live tiers explicit; unsupported live prerequisites not-run.
  - **Evidence**: Independent merger `/root/merger`, registered `rag-eval-merger`, accepted `fcc9f1f5c39041df046f0e9a304dc0a319d2b0c2` on 2026-11-27. Focused source/fresh emitted contract and driver suites passed 79/79 each; independent public-boundary probes passed 9/9 each. Checks cover actual session/graph composition, declared compact/follow-up accounting, immutable host bindings, safe audit/diagnostic projection, explicit artifact policy and resolved-root isolation, canary rejection, held accounting and zero-effect live refusal. An isolated canary-gate fault failed the intended payload-retention assertion; restored baseline passed 9/9 and live source remained unchanged. Local verdict: `.agent-work/2026-11-27/rag-evaluation-harness/merger/T014-fcc9f1f5-verdict.json`. Controlled evidence only; semantic grading, live quality and successor acceptance remain separate gates.
- [X] T015 [US4] Implement deterministic dimensions and bound semantic/human adjudication in eval/questions/grade.ts with tests/runtime/unit/question-grade.test.ts.
  - **Dependencies**: T014.
  - **Acceptance**: Valid citations cannot pass false claims; disputed/missing semantic judgment pending-human; digest-bound human decisions; no pending/not-run safety failure laundered into success.
  - **Evidence**: Independent resumed merger `/root/merger_resume`, registered `rag-eval-merger`, accepted `516d5c592783976ae159bc28912614cf0acc8afb` on 2026-11-28. Hash-bound worker source/fresh emitted suites passed 97/97 each; independent driver-to-artifact-to-grade probes passed 9/9 per layout. False claims fail despite valid provenance; missing/disputed semantics wait; stale human report/case/observation/rubric bindings refuse before evaluator effects; artifact substitution, missing usage/turns and deterministic safety failures cannot pass. Discovery remains a separate diagnostic. Two isolated fail-precedence and human-binding faults failed their intended assertions; restored baseline passed 9/9 and live source remained unchanged. Snapshot freshness passed 18/18. Local verdict: `.agent-work/2026-11-27/rag-evaluation-harness/merger-resume/T015-516d5c59-verdict.json`. Controlled fixture evidence only; T016, final batch verification/review and contributor publication remain separate gates, with live quality and successor scope unchanged.
- [ ] T016 [US4] Implement profile comparisons in eval/questions/compare.ts with tests/runtime/integration/question-evaluation.test.ts.
  - **Dependencies**: T015.
  - **Acceptance**: Reject incompatible bindings; report denominators/per-case/category/size and each repetition; no automatic production budget selection.

## Phase 7: Polish and cross-cutting verification

- [ ] T017 Verify source/emitted focused suites and existing foundation regression, complete requirement-to-evidence mapping in specs/008-retrieval-augmented-generation/checklists/implementation-evidence.md and run the scenarios in specs/008-retrieval-augmented-generation/quickstart.md.
  - **Dependencies**: T016, T024, T025.
  - **Acceptance**: SC-001–005 and SC-008 controlled evidence retained with candidate identity. SC-006/SC-007 require separate quality and actual retrieval measurements; record unrun gates. Worker self-checks do not replace independent merger acceptance.
- [ ] T018 Refresh affected context in context/architecture.md, context/architecture-evaluation.md, context/testing.md and context/progress_checker.md using scripts/agents/update-context.mjs with an evidence-based edits file before contributor handoff.
  - **Dependencies**: T017.
  - **Acceptance**: Existing format and evidence tiers preserved; current candidate passes context consistency; published linked PR gate remains separate.

## Phase 8: UC-02 retrieval and persistence

- [X] T019 [US1] Provision the pinned UC-02 dependencies in package.json and ./pnpm-lock.yaml and verify SQLite/extension loading on Windows and CI in tests/runtime/integration/question-index-platform.test.ts and .github/workflows/runtime-checks.yml.
  - **Dependencies**: T001.
  - **Acceptance**: T019 exclusively owns both dependency manifests for the UC-02 batch. Pin sqlite-vec, the Tree-sitter WASM runtime and Python grammar dependency where packaged, and the Transformers.js/ONNX runtime dependencies. Frozen installs and Windows/CI write/query/reopen/cosine and rollback checks pass. Reassess the store if compatibility fails.
- [X] T020 [US1] Implement guarded corpus segmentation and coverage in src/questions/chunks.ts and tests/runtime/unit/question-chunks.test.ts.
  - **Dependencies**: T004, T005, T019, T022.
  - **Acceptance**: Python class/function/method and decorator/nested names, logical-unit splits with original-definition linkage, deterministic whole-line fallback, complete provenance, 60 lines/4096 bytes, exact model token counts and no silent truncation.
- [X] T021 [US1] Persist and incrementally synchronize vector generations in src/questions/index.ts and tests/runtime/integration/question-index.test.ts.
  - **Dependencies**: T019, T020, T022.
  - **Acceptance**: Atomic commit, new snapshot ID with unchanged corpus reuse, concurrent readers, add/edit/delete/rename, interrupted update, revocation and stage reclamation, budget and stale-generation checks.
- [X] T022 [US1] Implement versioned controlled/local embedding adapters in src/questions/embedding.ts and tests/runtime/unit/question-embedding.test.ts.
  - **Dependencies**: T001, T005, T019.
  - **Acceptance**: Pinned tokenizer/profile, complete input checks, finite normalized vectors, typed cancellation/overflow, no external source transport.
- [X] T023 [US1] Implement hybrid retrieval and coverage receipts in src/questions/retrieval.ts and tests/runtime/unit/question-retrieval.test.ts.
  - **Dependencies**: T021, T006.
  - **Acceptance**: Stable rank/ties, exact-name semantics, no stale candidates, guarded re-admission and bounded complete coverage for scoped absence.
- [ ] T024 [US2] Integrate host-issued absence and changed-source/restart verification in src/questions/graph.ts, src/questions/presentation.ts and tests/runtime/integration/question-runtime.test.ts.
  - **Dependencies**: T012, T023.
  - **Acceptance**: Confirmed scoped absence versus partial/ambiguous cases; changed-source answers and unchanged vector reuse after process restart.
- [ ] T025 [US4] Implement pinned gold matching and mandatory scenario coverage in eval/questions/recall.ts, eval/questions/cases.ts, eval/questions/types.ts, eval/questions/runner.ts, eval/questions/compare.ts and tests/runtime/unit/question-recall.test.ts.
  - **Dependencies**: T016, T024.
  - **Acceptance**: Recompute score from the frozen pre-read observation, verify budget/profile binding and reject partial runs, deterministic containment/macro average, no oversized or stale hits, absence excluded from Recall@5, missing mandatory cases block acceptance.
- [ ] T026 [US4] Run the pinned real embedding benchmark and record measurements in specs/008-retrieval-augmented-generation/checklists/retrieval-evaluation.md.
  - **Dependencies**: T025; external explicit local embedding experiment release.
  - **Acceptance**: Report actual Recall@5 and evidence per required repetition. If below 0.8, evaluate an alternative without changing criteria; distinguish retrieval from real answer quality.

## Dependencies & Execution Order

The per-task dependency declarations above are authoritative; no phase releases its successors without the declared prerequisites and external authorization.

Task IDs remain stable. Follow declared dependencies even when a later-numbered prerequisite precedes an existing task. No task is marked [P] because shared integration is intentionally serialized within phases unless a future coordinator verifies registration/path ownership. US1: T007–T008; US2: T009–T010; US3: T011–T012; US4: T013–T016. Tests for later stories reuse the integrated foundation, not a second ownership implementation.

## Implementation Strategy

MVP = T001–T010 and T019–T023 after explicit release, controlled/source tier only. Then sessions T011–T012, evaluator T013–T016 and final verification/refresh T017–T018. T026 records the separate local embedding experiment gate. The ledger grants no live or implementation authorization. Each batch follows contributor preparation/manifests/merger/publication gates when released. Scope/numeric contract changes require a refreshed planning candidate and review; workers cannot edit judging criteria to pass.
