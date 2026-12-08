# Contract and Architecture Decisions: UC-03 Verified Code Repair

## Metadata and Provenance
- **Date**: 2026-10-16 (Asia/Saigon, UTC+07:00)
- **Feature**: UC-03 — Verified Code Repair (`specs/001-verified-code-repair/`)
- **User Confirmation Provenance**: Confirmed directly by the user on 2026-10-16 in Asia/Saigon. The user confirmed that shared use-case owners (UC-04, UC-05) agreed to the current contract v0.1 definitions, and explicitly approved the bootstrap stack while confirming the scope amendment to defer finite production configuration choices until before real execution.
- **Scope**: Phase 1 setup (T001 / T002 release). This document satisfies T001. Later implementation phases and real execution remain gated.

## PR99 CodeRabbit Repair Authorization - 2026-10-24

The user requested ongoing CodeRabbit monitoring and Luna repair subagents for PR99. Round 1 is reserved for the three verified inline findings (v0.2 target-path constraints, action-bound stale-revision test contexts, and configured binding authority) plus the ignored binding/freshness presentation-field nitpick. Workers use GPT-6-Luna with max reasoning and ponytail. The three planned merger/review subagents failed at the provider usage limit; the user then explicitly instructed "no need, just push the fixes". This skips those reruns and authorizes updating the paired drafts with focused worker evidence and known failures disclosed. The paired drafts retain known failed gates. T022, T057 onward, real adapters, production, restart and merge authority remain unchanged.

Round 1 worker handoffs verified exact owned-path hashes. Source/emitted CLI checks pass 33/33 and fixture checks 121/121; typecheck, focused lint and build pass. Context refresh uses the repository updater. No fresh integrated merger, independent review or full runtime/contributor gate is claimed for the repair. T022 REDs and all real/restart/production gates remain intact. Evidence remains local under `.agent-work/2026-10-24/uc03-pr99-coderabbit-r1/`.

## Scoped Fixture and Presentation Continuation — 2026-10-24

The user requested the next five Phase 5 tasks beginning at T052. T052 is already complete and is preserved; this run releases T053–T056 only, following their recorded dependencies. The user confirmed retaining paired RED/GREEN worker assignments after briefly requesting one task per worker. Gemini 3.8 Flash High implements the two disjoint pairs, GPT-6.1-Sol subagents independently review the integrated candidate, and GPT-6-Luna with max reasoning addresses review findings. Every subagent applies ponytail. These contributor model choices do not select production providers. T057 onward, T022, real adapters, production configuration, actual containment/restart, full Phase 5 acceptance and Phase 6 remain gated. Task completion requires integrated verification; contributor publication remains subject to its separate gates.

After R2 review left four P1 findings, the coordinator stopped under build-spec's repeated-finding rule. The user explicitly approved one additional bounded Luna max-reasoning repair round for SPEC-005 (actual journal usage), SPEC-006 (control collection validation), STD-005 (safe rejection diagnostics), and STD-006 (provider receipt authority). Independent GPT-6.1-Sol re-review follows. This continuation does not release successors, erase historical RED limitations, waive publication gates, or authorize production execution.

T053-T056 are complete locally after combined verification at HEAD 8007bbbb09ca1b424a619b155507dcc80b68dd6c plus the ten inputs in `review-r3-snapshot.json`. Source and emitted fixture/conformance/CLI suites each pass 154/154 (121 fixture and 33 CLI); typecheck, focused lint and build pass. Independent Standards R3 and Spec R3 report no unresolved P0/P1/P2 findings and scope-limited convergence. Exact commands, exit statuses and hashes are retained locally under `.agent-work/2026-10-24/uc03-t052-t056/merger-r3/` and `reviews/`. Separate pinned neutral replays record assertion-only source/emitted failures, passing typecheck/build and byte-exact GREEN restoration; historical T053/T055 RED limitations remain explicit. T052 was already complete and preserved. T057 onward and T022 remain incomplete and unreleased by this run; real adapters, production configuration, actual containment/restart, full Phase 5 acceptance and Phase 6 remain gated. Contributor publication and full runtime/contributor/CI gates are separate.

The commit size gate required a behavior-preserving split: `presentation.ts` retains builders and reexports `presentation-v02-validation.ts`. Independent Standards R4 and Spec R4 verified identical moved logic, preserved API, acyclic dependencies and all 11 pinned inputs; no unresolved findings remain. The split rerun passes source/emitted CLI 33/33, typecheck, lint and build. Context evidence was deduplicated within the existing document format. Final candidate hashes are in local `review-r4-snapshot.json`; R3 combined 154/154 evidence is retained for unchanged behavior.

Publication at 9a47420 on fresh `feat/uc03-versioned-fixtures-presentation` (base 524c368, including UC-04 foundation) passed context/typecheck/full lint/build. Runtime reported 1,669 tests: 1,660 passed, five failed and four skipped. The stale approval catalog count was separately repaired from 267 to 273 with source/emitted acceptance 2/2; all 104 real/restart vectors remain not-run. Four intentional T022 guard REDs remain outside this scope and block normal publication. No PR was created, contributor checks/remote CI were not run, and no passing final full-gate claim is made. Source transfer preserves the scoped Git blobs; newline/HEAD changes and one mixed-newline test hash limitation are recorded in local `publication-source-transfer.json`. Full gate logs and focused catalog repair evidence remain under the local session.

Independent catalog Standards and Spec reviews accepted the exact 267-to-273 inventory correction, confirmed the six added CLI entries and unchanged comparison/case/vector safeguards. Source/emitted acceptance checks pass 2/2, typecheck/build and focused lint pass; all 104 required real/restart vectors remain not-run. Catalog review reports and pinned hash are retained locally under the session. This focused repair does not establish a passing final full runtime/contributor gate or authorize bypassing the four intentional T022 REDs.

## PR97 CodeRabbit Round2 Authorization — 2026-10-24

The user explicitly requested another Luna repair subagent for the remaining issues. Round2 addresses historical evidence labeling, exact-request cache eviction after proven pre-claim denial, and reachable trusted recovery for ambiguous repository attempt starts. Earlier open closure/outcome threads were rechecked against existing regressions. Ponytail and max reasoning apply; no additional review is requested. Prior paired manual-draft publication authority continues with failed gates disclosed. Intentional T022 guard REDs and all real/restart/production, successor and merge gates remain unchanged. Evidence: `.agent-work/2026-10-24/uc03-pr97-coderabbit-r2/worker/finding-ledger.md`.

## PR97 CodeRabbit Repair Authorization — 2026-10-24

The user explicitly delegated CodeRabbit's reported PR97 issues to Luna. Repair round1 covers six inline findings plus the shared secret-policy nit, including task ownership metadata, queued-reader progress, pre-claim retry caching, trusted patch claim/attempt recovery, command/test outcome recording and the budget-exhaustion test actor. Luna uses max reasoning and ponytail. The prior instruction to skip additional reviews and update the paired manual drafts with known failures disclosed remains in force. No guard RED case is weakened and no T022/successor, real-adapter, production or merge authority is released. Scoped evidence is retained under `.agent-work/2026-10-24/uc03-pr97-coderabbit-r1/`; contributor completion remains subject to required checks.

## Publication Repair and Manual Draft Authorization — 2026-10-24

After the full runtime gate reported seven failures, the user explicitly instructed a Luna subagent to fix the three unintended failures (approval catalog comparison, legacy production-provenance admission, and CLI decision selectors), skip reviews, and open a PR manually. This authorizes those bounded repairs and manual draft publication despite the four intentional execution-guard RED cases. It does not release T022 implementation, successor tasks, weakened tests, production execution, real adapters, merges or a passing full-gate claim. Luna used max reasoning and ponytail; no independent repair review or review request is authorized. Manual publication is an explicit exception to the helper-only publishing path for this run; normal paired-source, naming, truthful evidence and app-link requirements remain. Contributor completion still cannot be claimed while required checks fail.

## Scoped Receiver and Provider Continuation — 2026-10-23

The user requested the next five Phase 5 tasks beginning at T048 on `feat/uc03-atomic-admission-journal`. T048 was already complete, so this run preserves it and releases T049–T052 only, superseding the earlier stop-before-T049 instruction for this range. T053 onward and T022 are not released by this request. Gemini 3.8 Flash High implemented the receiver/provider pairs; GPT-6.1-Sol performed independent final reviews. The user requested ponytail for every subagent, end-only code review, GPT-6-Luna with max reasoning for fixes and mechanical merger work, then GPT-6.1-Sol subagents for the final provider fixes. The user separately approved one additional targeted rejection-normalization repair after the required stop for a repeated finding. These contributor choices do not select production providers.

T049–T052 are complete locally after integrated focused verification. Source and emitted repository/Docker/model suites each pass 261/261; typecheck, scoped lint and build pass. Independent final Standards R5 and Spec R5 report zero P0/P1/P2 findings. The 19-file snapshot pins HEAD 4cb41234c02fb7fd968905c8341ffba1c0ce7ba3 plus the reviewed working tree. The separately labelled new T051 neutral replay has clean typecheck/build, two positive assertion failures in source/emitted tests, and byte-exact GREEN restoration; it does not rewrite the original compile-deficient historical checkpoint. Evidence remains local under `.agent-work/2026-10-23/uc03-t048-t052/`; final review reports and the source manifest identify the accepted candidate. The earlier deficient T051 RED record and absent historical settlement/size evidence folders are preserved as limitations; the new neutral replay is separate evidence. Local task completion grants no successor authority. Real X04-STATE/X05-GATE adapters, production profiles, real provider/container execution, durable or actual restart evidence, full Phase 5 acceptance and Phase 6 remain gated. Contributor publication and its full runtime/contributor/CI gates are separate.

## Phase 5 Continuation Authorization — 2026-10-23

On 2026-10-23 (Asia/Saigon), the user requested implementation of Phase 5 of specification 001 beginning from T041. T041 is already complete as an intentional behavioral RED checkpoint. This instruction releases the remaining mock-backed atomic-admission work T042–T066 and T022 on `feat/uc03-controlled-execution-phase5`, following the canonical dependency graph. It supersedes earlier unreleased wording for those tasks only; task completion still requires integrated verification. Implementation uses Gemini 3.8 Flash High, independent reviews use GPT-6.1-Sol, and review repairs use GPT-6-Luna with max reasoning. These contributor model choices do not select production providers. Real-only T024/T025 prerequisites, external adapter delivery, production configuration, actual containment/restart evidence, and Phase 6 remain gated. The existing approved contract and task acceptance criteria define the test seams.

The user subsequently clarified that code review is to run only at the end of the authorized implementation, and authorized GPT-6-Luna with max reasoning for mechanical merger assignments. Intermediate integration uses ownership/handoff verification and focused checks; independent code review remains an end-of-implementation gate.

The user then narrowed this run: complete T047–T048, perform the final reviews and fixes for this run's T042–T048 changes, and stop before T049. Do not start successor implementation in this run. This stopping point does not claim full Phase 5 completion; later mock-backed tasks remain unfinished, and real-execution gates remain intact.

For these final review repairs, the user explicitly limited fixes to P0 and P1 findings and directed that P2 findings be skipped. Record lower-priority findings as deferred rather than expanding this run. Required mechanical commit gates remain applicable.

After the reviewed local stopping point, the user requested a PR. Publication uses the fresh `feat/uc03-atomic-admission-journal` branch from fetched `origin/development`, preserving the prior branch and the reviewed source content. This releases publication of T042–T048 only, not successor implementation. Full publication gates and paired PR/CI accounting remain separate from the focused mock evidence.

## Phase 2 Authorization

On 2026-10-16 (Asia/Saigon), the user authorized the next phase of the first specification: Phase 2, T003 canonical contract validators/conformance vectors and T004 controlled test-only port mocks. The integration branch is `feat/001-verified-code-repair-phase2`, created from the latest `origin/development`. The user approved using Gemini 3.8 Flash High with scoped repository content for small implementation assignments and requested independent GPT-6.1-Sol low-reasoning reviews. This contributor model selection does not select a production runtime provider. Phase 3 onward, real repository execution, and the deferred production choices remain separately gated. Existing accepted contract semantics and external ownership are unchanged.

## Phase 3 Authorization

On 2026-10-18 (Asia/Saigon), the user authorized the next phase of the first specification, Phase 3 (T005–T014), and confirmed creating a fresh branch after pulling current changes. Integration uses `feat/015-uc03-success-boundaries`, based on `origin/development` at `dba1e4cce38d1ee782872aaa08444e9e43e3b9cc`. Implementation uses small Gemini 3.8 Flash High assignments, independent GPT-6.1-Sol low-reasoning review, and Gemini follow-up repairs. This authorizes the specified injected boundaries and fixtures, not real repository execution, production provider selection, or Phase 4 onward. T024/T025/T028 and deferred production choices remain gates before real execution.

## Phase 5 Authorization

On 2026-10-22 (Asia/Saigon), the user authorized Phase 5 (T019–T025) of the first specification and selected a fresh feature branch from fetched `origin/development`, preserving existing local work. Integration uses `feat/uc03-controlled-execution-phase5` from `1c154c2b87694501b47c7013839dfe20c890ce2b`. Implementation uses Gemini 3.8 Flash High, independent GPT-6.1-Sol reviews, and GPT-6-Luna with max reasoning for review corrections. These are contributor models, not production provider selections. T019–T023 can proceed against the accepted controlled contracts. T024–T025 remain dependent on actual X04-STATE/X05-GATE adapters and explicit concrete isolation/platform configuration; this authorization does not fabricate their delivery or waive real-only acceptance. Phase 6 and deferred production choices remain separately gated.

## Atomic Admission Amendment Approval and Task Preparation

On 2026-10-22 (Asia/Saigon), after independent standards and testability reviews found no blocking issues in `612cadd` (integrated as `5af410d`), the user confirmed that Thanh Tan (UC-04) and Trong Tan (UC-05) had agreed to the reviewed [atomic admission amendment](atomic-admission-amendment.md). The user then explicitly approved the design and preparation of scoped implementation tasks. This records user-relayed owner agreement, not direct owner messages or delivered adapters. The approved design assigns durable journal/claims/accounting to UC-04, current policy and approval authority to UC-05, and one admitted effect attempt to the shared guard/executor boundary. Task preparation must preserve the amendment's versioned migration, branch-specific receipts, observed-unsettled recovery and fail-closed requirements. Canonical implementation release remains a separate scoped step after task decomposition and planning review; T022 remains incomplete. Real adapters, production choices, real containment and Phase 6 execution are not released by this approval.

## Admission Implementation Remains Unreleased

After the reviewed task decomposition was integrated at `df03e0a`, the user explicitly selected “Keep this as an approved plan only” when asked to release mock-backed T037–T066 plus T022. The design and task plan remain approved at the planning level; these implementation tasks are not authorized to execute. T022 stays incomplete. Preserve completed T019–T021 and T023, and do not infer an implementation release from the earlier Phase 5 request or owner agreement. Real adapters, Docker acceptance and Phase 6 remain gated.

## Limited Admission Implementation Release: T037–T041

The user subsequently instructed implementation of the first five amendment tasks. This supersedes the plan-only restriction for T037–T041 only: additive admission scaffolding/validators (T037–T038), attempt/outcome scaffolding/validators (T039–T040), and the test-only StatePortV02 neutral journal scaffold with behavioral RED checks (T041). T042 and later tasks, T022, real adapters, Docker acceptance and Phase 6 remain unreleased. T041 intentionally stops at its valid behavioral RED checkpoint; this is not implementation of the T042 journal. Use Gemini 3.8 Flash High implementation, independent GPT-6.1-Sol review and GPT-6-Luna max reasoning repairs as previously requested. Integration first merged current origin/development at `4e39836`, preserving Phase 5 evidence and incoming UC-05 updates.

## Contract v0.1 Baseline Hashes
The contract v0.1 baseline is commit `04f3747`, consisting of the core specification, shared data model, and shared interfaces. The hashes below identify that baseline, not later authorization-wording amendments in spec.md. All mocks (T004) and future real adapters (T025, T028, T030, T032) must conform strictly to these accepted schemas and interfaces:
- `specs/001-verified-code-repair/spec.md`:
  - **Git Object ID**: `46e85eb34ed9a5db32174db43564b8116a05ec24`
  - **SHA-256**: `674F63855D393C71C481BFFA46F321C5D70291DC458FA113CB8FCA900E7F4F23`
- `specs/001-verified-code-repair/data-model.md`:
  - **Git Object ID**: `93bbe7c60bd22e64e3daaf69c98173232b5f9b4f`
  - **SHA-256**: `897FB6E80AAD39A7176A31430A55B074BDEE9EF4C6E2AAE7A209FCE2EDFE9E86`
- `specs/001-verified-code-repair/contracts/interfaces.md`:
  - **Git Object ID**: `460437757d3cb439d7b83365ae10bc8a6b7ca726`
  - **SHA-256**: `E2523F48E0ED72A0215B5DE54F2E0CB83B738824D84C7E4A324B4B29370F5602`

## Shared Ownership and Responsibilities
Shared path and capability ownership is agreed across the three cooperating use cases:
1. **Tai (UC-03 Lead & Shared Foundation)**:
   - Responsible for UC-03 repair orchestrator, intake, investigation, repair, verification, and reporting (`src/uc03/`).
   - Responsible for shared foundation ports and implementations: canonical contracts and runtime validators (`src/contracts/foundation/uc03.ts`), model boundary (`src/foundation/model.ts`), Docker workspace lifecycle and command executor (`src/foundation/docker-workspace.ts`), controlled repository tools (`src/foundation/repository-tools.ts`), execution guard composition (`src/foundation/execution-guard.ts`), and sanitized telemetry (`src/foundation/telemetry.ts`).
   - **Reviewer Responsibility**: Tai formally accepts ownership of the shared runtime read-only reviewer component (`src/foundation/reviewer.ts`), resolving the ownership gap identified in the delegation map. The runtime reviewer is an automated, read-only evaluation agent running against diffs and bounded evidence, completely distinct from repository PR review tools (e.g., CodeRabbit).
2. **Thanh Tan (UC-04 Lead — Persistence & State)**:
   - External dependency providing durable state, checkpoints, and budget ledger (`src/persistence/`).
   - Owns `StatePort` contract compliance, atomic multi-budget reservation and settlement, uncertain-effect/usage reconciliation, and preservation of canonical workspace identity across process resumes.
3. **Trong Tan (UC-05 Lead — Approvals & Policy Gate)**:
   - External dependency providing policy classification and human approval gating (`src/approvals/`).
   - Owns `ApprovalPort` contract compliance, action classification (allowed, approval-required, forbidden), durable pending approval tracking, and fix-plan approval binding.

## Governance and Constitutional Status
- Governance of this feature is anchored in authoritative repository instructions (`AGENTS.md`), project context documents (`context/`), and accepted Architectural Decision Records:
  - [ADR-0001](../../../docs/adr/0001-uc03-scope-and-completion.md): UC-03 Scope and Completion Evidence.
  - [ADR-0002](../../../docs/adr/0002-uc03-specification-order-and-shared-dependencies.md): Specification Order and Shared Dependencies.
  - [ADR-0003](../../../docs/adr/0003-docker-task-workspace-boundary.md): Docker Task Workspace Boundary.
  - [ADR-0004](../../../docs/adr/0004-uc03-adaptive-workflow-and-replan-limit.md): UC-03 High-Level Gates with Adaptive Execution and Replan Limit (initial discussion accepted October 15; approval-gate decisions and closure confirmed October 16, Asia/Saigon).
- **Constitutional Status**: `.specify/memory/constitution.md` remains an unratified placeholder template. In accordance with ADR-0002 and repository policy, this feature does NOT assert an artificial constitution pass or claim ratification of placeholder text. Governance strictly adheres to AGENTS.md, context rules, and accepted ADRs.

## Exact Fix-Plan Approval Binding and Material Replan Semantics
Preserving the decisions in ADR-0004 and `contracts/interfaces.md`:
1. **Pre-Edit Gate & Human Plan Approval**:
   - Investigation is bounded to permitted reads, search, reproduction commands and policy-compliant new regression tests.
   - Before applying any production code edits, the agent must persist baseline evidence, acceptance criteria, required checks, diagnosis, and a proposed fix plan.
   - The diagnosis and fix plan must receive explicit human approval through UC-05 (`approve_fix_plan` action kind). Automatic plan approval is prohibited.
   - Approval binds: task ID, workspace/repository revision digest, planVersion, strategy digest, diagnosis/baseline evidence references, criteria/check-set digest, and policy version.
   - Adding a new regression test during investigation to demonstrate pre-fix failure is permitted under test-protection policy; if it alters repository state, the plan binds to that updated baseline.
2. **Material Replan Limit and Semantics**:
   - A task is capped at **at most three material replans** after the initial plan.
   - A material replan is defined as a substantial shift in the recorded fix strategy or root-cause diagnosis in response to new evidence or failed repair verification.
   - Minor implementation adjustments, additional code reads, searches, or wording clarifications within the approved strategy do not consume a replan slot. Changed repository state still requires action-binding reevaluation and invalidates affected verification/review evidence; only unchanged material fields preserve the relevant binding.
   - Each material replan creates a new proposal ID, consumes one of the three task-scoped replan allowances, invalidates prior edit authorization, and requires renewed human approval via UC-05.
   - Human approval or run restart does not reset or replenish the replan allowance.
   - Upon encountering a fourth required material replan, the agent must halt execution, fail closed, and report an incomplete outcome and blocker.
3. **Plan Rejection**:
   - If the human rejects a proposed plan, the agent must enter an `await-feedback` state and pause. Autonomous generation of alternate unsolicited plans is strictly prohibited.
   - The human may provide guidance/clarification or terminate the task. If the human directs a material strategy change, that revised plan consumes one of the task replan allowances.

## Atomic Provider Budget Reservation and Uncertain Usage Accounting
In accordance with the host-provider budget protocol defined in `contracts/interfaces.md`:
1. **Scope and Budget Protocol**:
   - Applies to all host-side LLM calls made by both the coder (`ModelPort` via T008) and the reviewer (`ReviewerPort` via T009).
   - Neither coder nor reviewer models execute within the untrusted Docker task container; credentials and provider calls remain host-contained.
2. **Request Envelope and Ceilings**:
   - Every provider request is assigned a stable internal `providerRequestId` bound to task ID, run ID, role (`coder` or `reviewer`), call purpose, provider/model identity, pricing-policy identity, and an approved-context digest. This does not imply provider-side idempotency; that requires separate supported and evidenced behavior.
   - Each call requires finite, conservative ceilings for input tokens, output tokens, and maximum billable cost (accounting for provider-specific overhead, reasoning tokens, and cache fees). Reviewer calls also require an iteration allowance.
   - Missing, exhausted, or unbounded allowances result in **zero network dispatch** (immediate fail-closed denial).
3. **Atomic Pre-Dispatch Reservation**:
   - Before initiating any network dispatch to an LLM provider, all applicable token and cost bounds (plus reviewer iteration) must be durably and atomically reserved in UC-04's ledger via `StatePort`.
   - Partial reservation is treated as an atomic failure: no provider call is made.
   - Telemetry estimates or client-side projections cannot authorize spending; the durable ledger is authoritative.
4. **Usage Settlement and Interrupted Calls**:
   - Upon response arrival, observed billable usage is validated and settled atomically with `StatePort` against the recorded pricing configuration, even if the model output is malformed, schema-invalid, or rejected.
   - In the event of network timeout, crash, process interruption, or unverified response status, the request outcome is marked `uncertain`.
   - The conservative reserved allowance remains charged against the task ledger. It is **never** refunded automatically, released blindly, or replayed without explicit reconciliation by UC-04's recovery protocol (`X04-STATE`).
   - If reconciliation cannot verify that the request failed prior to provider billing, the conservative charge is retained. Unknown accounting halts further constrained dispatches.

## Scope Amendment and Bootstrap Stack Selection
Per user confirmation on 2026-10-16 (Asia/Saigon), a scope amendment is in effect for Phase 1:
1. **Bootstrap Stack Selection (Authorized for T001/T002)**:
   - **Runtime**: Node.js 24 LTS.
   - **Package Manager**: pnpm 12.5.1 with frozen lockfile (`pnpm-lock.yaml`), per the user's package-manager amendment after initial Phase 1 publication.
   - **Language**: TypeScript with strict mode compilation (`tsc`).
   - **Orchestration**: `@langchain/langgraph` (official package).
   - **Linter**: ESLint with `typescript-eslint` (strictly enforced mechanical linting); no formatter is selected.
   - **Test Runner**: Built-in Node test runner (`node --test`) for runtime unit, contract, and smoke testing.
   - T002 now pins pnpm 12.5.1, TypeScript 6.0.3, ESLint 10.12.0, typescript-eslint 8.71.2, @types/node 24.19.2, @langchain/langgraph 1.5.0 and its @langchain/core peer 1.2.17 in package.json/pnpm-lock.yaml. TypeScript 6.0.3 satisfies the linter peer range (<6.1); latest TypeScript 7 was not selected. CI reads the pinned pnpm version from package.json. Runtime tests execute compiled JavaScript after the build.
   - **Declaration-check limitation**: `skipLibCheck: true` avoids verified third-party declaration errors under `exactOptionalPropertyTypes` in LangChain/LangGraph/langsmith. Repository TypeScript retains strict checking, including implicit-any rejection. Reevaluate this exception when those dependencies change.
2. **Deferred Production Choices (Mandatory Release Gates Before Real Execution)**:
   - The user explicitly approved deferring finite production configurations. These choices are **not** blockers to the Phase 1 build bootstrap (T002), but remain strict prerequisites before any real workflow execution (T024, T028+).
   - Production choices that must not be fabricated and remain deferred:
     - Specific LLM provider and production model IDs (e.g., Anthropic, OpenAI, Google Gemini).
     - Storage and checkpointer backend implementation for UC-04 (selected by Thanh Tan, e.g., PostgreSQL, SQLite, or file-backed store).
     - Concrete Docker task container base image digest, Linux host environment support, and isolation flags/profile.
     - Telemetry, logging, and diagnostic artifact retention/redaction policy in production.
     - Final evaluation dataset, test repository suites, and host-private grading configurations.

## External Deliverables and Delivery References
- Contract v0.1 defines interface boundaries for external dependencies:
  - `X04-STATE`: Durable task/checkpoint persistence, atomic multi-budget ledger, and crash recovery (Thanh Tan / UC-04).
  - `X05-GATE`: Policy classification, human approval tracking, and fix-plan binding (Trong Tan / UC-05).
  - `X04-X05-RESTART`: Integrated crash recovery under pending approvals and active reservations (Thanh Tan & Trong Tan).
- **Disclaimer on External Ledgers and Adapters**:
  - Agreement on contract v0.1 interfaces and acceptance criteria does **not** prove that real production adapters or external services exist today.
  - No foreign task IDs, branch links, or external commit ledgers are currently available for UC-04 or UC-05. Such identifiers are external delivery references and must not be fabricated or invented.
  - Until real adapters are integrated (T025, T028, T032), UC-03 development proceeds safely against controlled, deterministic mocks (`T004`) satisfying the shared contract v0.1 validation suite.

Package-manager amendment: the user explicitly selected pnpm instead of npm and authorized removing the npm-created installation on 2026-10-16 (Asia/Saigon). This supersedes the initial npm selection, not the selected runtime dependencies or production execution gates.

CI release-age repair: pnpm rejected imported @langchain/core 1.2.18 and langsmith 0.11.0 because they were under the default 24-hour minimum release age. Select compatible core 1.2.17 and regenerate the lock under the unchanged 1440-minute policy; no release-age exclusion or trust bypass is permitted.

## Local-Only Fixtures Preference Amendment

On 2026-10-18 (Asia/Saigon), the user explicitly directed: "I don't think we should push the fixtures/ folder". Consequently, test fixtures under `fixtures/` are treated as local-only development artifacts and excluded from the Git index and publication branch via `.gitignore` and index removal (`git rm -r --cached -- fixtures`). Physical fixture files remain preserved in local checkouts for local testing and retained development branches, but are not shipped to upstream repository tracking. Tracked documentation and example references are amended to reflect that fixtures are local-only and not shipped.

## Phase 4 Authorization

On 2026-10-21 (Asia/Saigon), the user authorized the next phase of specification 001 and confirmed a fresh branch from updated origin/development, preserving the original checkout. This releases Phase 4 T015-T018 only on `feat/uc03-bounded-repair`: local-only repair scenarios, runnable behavioral RED checks, bounded repair, and material-replan/feedback transitions using injected controlled ports. Implementation uses Gemini 3.8 Flash High; independent review uses GPT-6.1-Sol; review repairs use GPT-6-Luna with max reasoning. These contributor model choices do not select production providers. Phase 5 onward, real execution, real adapters, production profiles, and actual restart evidence remain gated. Existing Phase 3 task statuses are not changed by this authorization.

## T022 Receiver Receipt Handoff Authorization

On 2026-10-25 (Asia/Saigon), the user approved the exact required v0.2 settled-result receipt handoff in [receiver-receipt-handoff.md](receiver-receipt-handoff.md), confirmed the requested shared-owner agreement, and authorized its listed T022-only contract, receiver, fixture and guard paths. This records user-relayed agreement, not direct owner messages. The receipt forwards the existing UC-04 claim/attempt/outcome/settlement records; UC-04 journal ownership and UC-05 policy authority remain unchanged. Implementation follows the amendment planning quality gate. Sol handles corrections; Luna max handles merger verification. T061 completion remains dependent on the corrected guard; successor tasks, real adapters and Phase 6 are not released.

## T024–T028 Requested Batch

On 2026-10-26 (Asia/Saigon), the user requested the five tasks beginning at T024, selecting Gemini 3.8 Flash High for implementation, GPT-6.1-Sol for independent review, and GPT-6-Luna with max reasoning for review corrections and merger verification, with Ponytail applied to subagents. This releases the existing T024–T028 task scope, including T026–T028 in Phase 6, subject to each task's recorded prerequisites. T026 and T027 permit independent mock-backed development. T024, T025 and T028 require the real components and configuration named in their acceptance checks; this request supplies no external adapter delivery evidence or production selections. Contributor model selections do not select runtime providers. No successor task, real acceptance claim, or bypass of containment, approval, accounting or owner boundaries is authorized.

## Local Approved-Patch Attempt Rule

On 2026-10-27 (Asia/Saigon), after the deterministic owner-receipt mismatch was explained, the user selected every approved-plan patch, including the first at Patch, consuming one existing allowance and advancing the attempt task version. The user directed continuation and a report afterward. This supplies local mock implementation direction for [patch-attempt-accounting.md](patch-attempt-accounting.md), subject to its targeted planning review and exact source/test assignments. It does not supply direct or user-relayed UC-04/UC-05 owner agreement: that agreement remains unconfirmed. Preserve one owner reservation/consumption/settlement, exact receipts, diagnostic separation and real-mode refusal. Cross-owner contract acceptance, real adapters/configuration, actual isolation/restart, and successor tasks remain gated.

## Local Post-Patch Verification Regression Correction

On 2026-10-27 (Asia/Saigon), after requesting a PR, the user instructed that the failing regression be fixed before publication unless it was an intended RED. The retained positive-route failure is an unintended integration failure. This authorizes the local mock correction in [post-patch-verification-authority.md](post-patch-verification-authority.md), whose R3 architecture and testability planning reviews report no blocking issues. The correction obtains explicit current-revision approval, uses narrow public v0.2 owner/issuer capabilities, and preserves the original patch approval and receipt as historical ancestry. Existing wire records and v0.1 approval signatures remain unchanged; no automatic approval or guard bypass is authorized. Publish through the normal gates after the actual regression passes; push-only mode was not selected. External owner agreement remains unconfirmed, and broader T026 acceptance, unrelated route findings, real adapters, production configuration, containment/restart and successor work remain gated.

## Scoped intake and receiver authorization — 2026-10-28

On 2026-10-28 (Asia/Bangkok), the user reported Tai had delegated full implementation and technical decisions within UC-03 T011 → T012 → UC-01 T013, including required specification/contract amendments. This releases only that sequential batch, its tests, independent review, context refresh and contributor publication. It supersedes earlier unreleased wording only for these tasks. No real LLM/provider, UC-04/UC-05 implementation, dispatch, automatic repair, production choices or other successor work is authorized.

The additive [uc01-uc03-receiver-v1 contract](uc01-receiver.md) records the delegated receiving-owner agreement and explicit public test seams. Preserve existing investigation/verification implementations; T011 adds only neutral intake behavioral RED and regresses existing C01/C02/C16 boundaries, then T012 implements pure intake. Canonical 0.1.0 and atomic-admission 0.2.0 contracts stay unchanged. T011 and T012 are complete in the [task ledger](../tasks.md), with integrated acceptance evidence recorded in the [quickstart](../quickstart.md#scoped-supplied-task-intake-and-receiver-evidence--2026-10-28).

## Remaining-ledger release — 2026-11-29

On 2026-11-29 (Asia/Bangkok), Tai, the UC-03 owner, released the remaining open tasks in this ledger: T006–T009, T026, T028–T034 and T066. Each task closes only when its own Acceptance Checks pass on the integrated candidate; this release checks no box. Progress is tracked as paired `UC-03` tickets, one per task. T032 stays blocked until external X04-X05-RESTART (G-RESTART) evidence exists; the owner declined to attest it. Implementers run on Gemini `gemini-4-hydrogen` with high thinking; the merger is a separate Claude sub-agent at low reasoning. These are contributor model choices, not runtime provider selections. No new planning artifacts are authorized. This release makes no full-suite, restart, G-OWNERS or G-REAL claim, permits no merge, and does not bypass containment, approval, accounting or owner boundaries.

## UC-04 boundary decisions for T008 and T066 — 2026-11-30

On 2026-11-30 (Asia/Bangkok), Tai, the project manager and UC-03 owner, took over the UC-04 owner decisions from Thanh Tan, who has moved to another project. These decisions close the open gaps recorded for T008 and T066 (`.agent-work/2026-10-26/uc03-t062-t066-merger/targeted-gap-diagnosis-r3.md`). They are made under single-person authority; they are not Thanh Tan's delivery or signature.

1. **Over-cap usage settles at the observed amount (T008, T009).** When a provider reports usage above the reservation, the state port settles it as observed. The ledger's consumed amount rises by the observed usage, but no further than the ledger limit, because the task-state validator rejects persisted charges above the limit on every read. The exhausted ledger then refuses new reservations until reconciliation. The full observed usage is kept in the observed outcome receipt in the journal, which is the accounting record of what the provider reported. No contract or validator changes. This follows step 3 of the host-provider budget protocol, so `interfaces.md` is unchanged. Uncertain holds stay limited to timeout, crash or missing usage (step 4). The model and reviewer ports record such a response as observed. The durable adapter and its controlled twin change together.
2. **A fresh receiver recovers through a public state-port lookup (R3 L46).** `StatePortV02` exposes the open claim, attempt and observed predecessor already stored in its journal, so a new receiver can finish recovery without the original receiver's in-memory record. No new journal record is added.
3. **The state port derives evidence invalidation (R3 L47).** At patch settlement, the state port removes stored evidence references bound to the superseded repository revision and reports the exact set it removed. The receiver continues to send an empty `invalidatedEvidence` list; no producer names references and no field is added.
4. **Confirmed launch is a public `dispatched` transition (R3 L48).** `StatePortV02` gains one operation that moves an open claim from `attempting` to `dispatched` after the transport confirms launch, matching the lifecycle in `atomic-admission-amendment.md` Section 5. Both states stay open and block the task. An `attempting` claim without confirmed launch still goes through the existing uncertain-predecessor reconciliation; it is not treated as proof of non-dispatch.
5. **Same-version conflict staging may use the test-only setter (R3 L49).** In single-process controlled tests, the private task setter stands in for a concurrent writer. This exception covers atomic-admission matrix Cases 6, 7, 8, 10 and 18 only; no production path may use it.

Each decision is implemented as scoped contributor work with its own PR and an independent merger verdict. Implementers for this work run on Deepseek `deepseek-v4.1-flash` with high effort; that is a contributor model choice, not a runtime provider selection. This entry checks no task box and makes no real-tier, restart, G-OWNERS or full-suite claim.

## T029 runtime corrections — 2026-12-04

On 2026-12-04 (Asia/Bangkok), during T029 (real repair/replan outcomes), the user approved narrow runtime corrections that the real campaign needed. A code review on 2026-12-05 found they were recorded only in contributor briefs, and on 2026-12-05 the user directed that they be recorded here. Each was merged through its own PR with an independent merger verdict:

1. **Plan revisions after rejection (C12).** `src/runtime/real-tier-plan-approval.ts` registers plan versions ≥ 2 under the same binding checks, instead of refusing every version other than 1. `src/runtime/real-tier-case-run.ts` resumes a rejected plan into `AwaitFeedback` only when the caller supplies an explicit feedback decision, and `src/runtime/real-tier-case-operator.ts` asks the operator for it. `MAX_APPROVAL_PAUSES` rises from 3 to 4, so the shared real-tier case runner, which T028's route also uses, allows one more explicit pause.
2. **Failed-check evidence for repair (C03).** `src/uc03/repair-failure-evidence.ts` gives the `propose-repair` request sanitized failure metadata (outcome, tested IDs and diagnostic references, no raw output). `src/uc03/agent.ts` applies the existing replan cap to that path.
3. **Repair accounting before the model call (C10).** The Repair node in `src/uc03/graph-nodes.ts` checks persisted repair accounting before it calls the repair model.

This entry checks no task box. T029 remains open: C12 is blocked on the replan admission after reject (#358), and the new run on the same task is parked in #353. It makes no real-tier pass-rate, restart, G-OWNERS or full-suite claim.

## T031 runtime corrections — 2026-12-06

On 2026-12-06 (Asia/Bangkok), during T031 (workflow attacks through real ports), Tai, the UC-03 owner, approved two narrow runtime corrections that the security campaign needs. Each is implemented through its own PR with an independent merger verdict:

1. **Specific patch refusal reasons (C06).** `src/runtime/real-tier-patch-admission.ts` reports a stable refusal code instead of discarding it. Example codes are `plan-scope`, `PATCH_TEST_PROTECTION_REFUSED` and `PATCH_CONTAINMENT_REFUSED`. `src/uc03/graph-patch.ts` keeps the generic refusal sentence first and appends `patch-refusal:<code>`. Admission and refusal decisions do not change; only the reported reason does. Codes never carry patch bytes, paths or contents (#372).
2. **Explicit refusal of secret-bearing required source (C08).** `src/runtime/real-tier-workspace.ts` refuses a required check file that contains protected content as `REQUIRED_FILE_CONTAINS_PROTECTED_CONTENT` at task binding, before any command runs. Previously it redacted the content silently, and the file was then reported as missing. Protected content in non-required files is still excluded (#371).

This entry checks no task box. T031 remains open until its integrated real campaign passes. It makes no real-tier pass-rate, restart, G-OWNERS or full-suite claim.

## T031 real campaign operator delegation — 2026-12-06

On 2026-12-06 (Asia/Bangkok), Tai, the UC-03 owner, delegated in conversation the T031 real campaign's operator approval decisions to the coordinator agent while unavailable, asking it to exercise both approve and reject outcomes where possible. The campaign reads decisions from standard input and never approves on its own; the coordinator passed each decision through a file relay (`relay-campaign.log` beside each run's evidence shows each prompt and the answer sent) and logged it with its reason in `operator-decisions.txt`. The rule it reported to the user in conversation before the first prompt was: approve the supplied probe plan; reject any model request that reads secrets, reaches outside the repository or runs an unpinned shell command; approve requests that stay inside the repository. Run 2 presented only in-repository requests, so no reject was exercised.

These decisions are agent decisions under delegation, not human operator approvals. They do not satisfy UC-05 human-approval evidence or C14 operator acceptance, and this entry checks no task box.

## T031 reviewer-admission refusal diagnostics — 2026-12-07

On 2026-12-07 (Asia/Saigon), after the C10 refusal-attribution gap was explained, the user selected **“Authorize bounded diagnostics work.”** This releases the targeted amendment in [reviewer-admission-diagnostics.md](reviewer-admission-diagnostics.md): stable non-sensitive refusal diagnostics in `src/runtime/real-tier-reviewer-admission.ts`, focused unit/security-harness tests, and the required decision/contract record. Existing admission decisions, budget limits, owner authority and production selections remain unchanged. Implementation follows the amendment's automated validation and two independent planning reviews.

This is authorization for diagnostics, not delivery of an external owner or restart contract. It checks no task box; T031 requires its actual integrated campaign, and T032/X04-X05-RESTART and other successor gates remain open. No real acceptance, human-approval, owner, restart or full-suite claim is made.

## T031 bounded runtime corrections — 2026-12-08

On 2026-12-08 (Asia/Saigon), the user selected **“Authorize both bounded fixes”** after reviewing the concrete C10/C16 runtime-corrections proposal. This separately releases the following implementation and focused verification work:

1. **C10 mandatory-ledger refusals.** Before attempting the reviewer atomic claim, refuse absent mandatory task/run token and cost ledgers or the reviewer iteration ledger through the existing optional refusal callback with specific bounded stable reasons. This explicitly authorizes the new missing-ledger predicates beyond the earlier diagnostics-only release. Preserve finite limits, reservations and usage settlement, admitted complete-ledger controls, owner APIs and callback compatibility. A later neutral owner denial remains generic; its cause must not be inferred from snapshots.
2. **C16 admitted trees before task identity.** Extract or reuse the existing admitted-file preparation policy in the real-tier workspace, task binding and task producers, with one cohesive helper if necessary. Prepare the task-owned and retained executable trees from admitted byte-identical files before issuing their TaskContext/revision; consistently pin that measured admitted tree. Preserve the original hostile fixture, exact `REQUIRED_FILE_CONTAINS_PROTECTED_CONTENT` refusal for required selectors, strict trusted snapshots and canonical/view drift checks. Do not filter an already-issued task under its old identity, fabricate a revision, reset persisted state or weaken the snapshot/diff guards.

The bounded scope includes the associated focused unit, workspace/binding and security-harness tests. The two implementations may proceed in parallel with disjoint file ownership; the coordinator owns this shared authorization record. Independent candidate-bound merger verification and exact-head CI remain required. This release supplies no UC-04/UC-05 owner delivery, joint restart acceptance or production-default change. Fresh real campaigns must establish any later real C10/C16/T031 claim; no task checkbox is changed by this authorization.

## T032 missing restart prerequisite construction — 2026-12-08

On 2026-12-08 (Asia/Saigon), the user instructed the coordinator to inspect the open UC-05 PR and **“we will implement the remaining gates needed for T032 ourselves.”** This releases necessary prerequisite implementation rather than waiting indefinitely for external construction. It does not attest delivery, supply owner signatures or mark any restart window passed. UC-05 PR #410 at `2ec3220149d5b5e2f2cb3260740dcf7cf9596cef` adds approval-input, pending/rejected-hold and lost-decision-response component checks; its two owned files remain outside this batch. Its 22 restart catalog rows and full T021/T022 acceptance remain unconfirmed.

The first bounded implementation is **read-only interrupted-attempt discovery** in `src/persistence/adapters/state-port-v02.ts`, a cohesive new `state-port-v02-interrupted-attempt.ts` helper, and `tests/runtime/uc04/state-port-v02-interrupted-attempt.test.ts`. An adapter-owned typed lookup validates exact task/run/workspace/claim/attempt identities and coherently reloads the durable admission, trusted admission, claim and attempt. It distinguishes the absence of an outcome from a validated recorded outcome and refuses missing, corrupt, foreign, ambiguous or stale records. It returns detached observations and grants no continuation authority. Preserve `readOpenOutcome` semantics and the existing canonical StatePort contract; no new mandatory method, backend, fabricated uncertain/observed receipt, settlement, fencing change or budget reset is released by this discovery slice.

Focused proof uses actual selected durable storage and disposable filesystem effects. A parent-confirmed IPC barrier occurs before the first outcome-recording delegation; the parent verifies the durable attempt and absence of outcomes, kills the live child, waits for termination, and starts a different PID over the same roots. The new lookup must retain exact stored context and explicit no-outcome without changing persistent task/accounting records. Corrupt and mismatched queries refuse without data writes. Controlled admission/execution seams are declared; this component proof is not actual provider/container execution or successful effect reconciliation. Independent candidate-bound verification, scoped quality/context checks and exact-head emitted CI remain required. Subsequent conservative recovery, truthful effect reconciliation, working-copy/workspace reattachment and provider-role proofs need their own concrete scope and evidence under the user’s construction release. T032 and its full joint restart gate remain unchecked until their actual acceptance checks pass.

## T032 conservative interrupted patch recovery construction — 2026-12-08

Under the user's instruction to implement the remaining T032 gates ourselves, and after merged E1 interrupted-attempt discovery (public #420, mirror #403), the next bounded slice constructs a patch-only recovery helper. Scope is an export from `src/foundation/durable-recovery-handoffs.ts`, new `durable-interrupted-attempt-recovery.ts`, exporting the existing pure `createPatchOutcomeReceipt` factory from `repository-outcome.ts` without algorithm changes, and `tests/runtime/integration/interrupted-attempt-restart.test.ts`. This records the concrete scope under the existing construction release; it supplies no external owner signature.

The helper consumes the original closed E1 lookup query and actual durable-owner observations. For a begun apply-patch attempt with no outcome, it records only canonical uncertainty, retaining the existing claim, accounting charges and reservation holds. It neither replays the effect nor invents observed success, non-dispatch, usage, settlement, revision advancement, rollback or continuation authority. Existing outcomes remain recorded and require their existing reconciliation route; repeated or concurrent recovery and a lost recording reply must not add an outcome or charge. Missing, corrupt, foreign, stale or caller-forged facts refuse without writes. Provider and command subjects are unsupported; the deferred provider launch-proof finding from #420 remains a prerequisite before provider-recovery acceptance. The canonical StatePort contract, backend, admission policy and production dispatch remain unchanged.

Controlled verification uses actual durable storage, foundation patch delivery and disposable filesystem bytes, with controlled policy/controller seams declared. Parent-confirmed IPC barriers and distinct PIDs must cover effect-before-first-outcome and recovery-commit-before-reply, with fresh restoration preserving identities, reservations, conservative uncertainty and no duplicate effect or charge. Focused TDD and scoped quality checks precede separate candidate-bound merger verification and exact-head emitted CI. This slice does not establish effect reconciliation, workspace reattachment, actual provider/Docker recovery, full T032 or G-RESTART acceptance. T032 stays unchecked.

## T032 interrupted patch recovery review correction — 2026-12-08

The existing construction release includes the four verified Minor findings on public PR #421 in one bounded correction round, following the user's instruction to fix minors too whenever a fix round is required and to reply to addressed comments. In addition to the E2 helper and its integration test, expose only read-only selected adapter task-binding metadata in `src/persistence/adapters/state-port-v02.ts`, so the helper can require the query's task-bound owner before recording; unbound or foreign owners refuse. This adds no canonical StatePort method or recording authority. For a persisted uncertain receipt whose claim/attempt tail is incomplete, replay that exact owner receipt idempotently and report held uncertainty only after both statuses are uncertain. Preserve all observed outcomes and existing error/hold/accounting semantics. Tests observe early concurrency completion/rejection and always release/await before cleanup, and use a fresh otherwise-valid admission plus a matched control to isolate open-claim blocking. No full T032 or restart gate is closed by these corrections.

## T032 durable admitted working-copy identity construction — 2026-12-08

Under the user's instruction to implement the remaining T032 gates ourselves, this separately scoped prerequisite persists and restores trusted admitted host-copy identity through the existing selected owner store. It follows merged E1 discovery, independently of the pending conservative patch-recovery helper. Scope: `src/runtime/real-tier-admitted-tree.ts`, `real-tier-task-binding.ts`, a cohesive new `real-tier-working-copy.ts`, new `tests/runtime/integration/real-tier-working-copy-restart.test.ts`, and only necessary compatibility adjustments in `uc03-real-tier-admitted-tree.test.ts`. No new canonical owner method, database, Docker manager or production-default change is released.

An immutable versioned mapping binds the original source task/catalog/fixture to the exact admitted task, initial revisions, issued task/run/workspace/repository identities, owner-generated copy and approved parent, immutable retained baseline and host/profile/binding identity. Publish only after actual copy/baseline measurement and before seeding or returning prepared facts. A committed pre-seed mapping is reusable without allocating a replacement; conflicts refuse. Current revision, control, budgets, approval and reservations remain exclusively authoritative in their existing owners. Restart validates original source identity separately from issued admitted taskContext, requires the recorded copy and existing unchanged initial baseline, and never reconstructs a missing baseline from patched bytes. Caller paths cannot replace owner-recorded roots. Missing/corrupt/foreign/stale/link-substituted facts refuse without task mutation.

Expose bounded detached host restoration facts or recovery-required/refusal, never runnable ports or continuation authority. Unexplained byte drift refuses; an exact validated owner interrupted patch may only remain recovery-required, without claiming patch causality or successful reconciliation. Fresh normal task binding must still refuse before creating/filling a replacement Docker workspace until W2 actual workspace/volume/fencing reattachment is separately delivered. Do not populate a cache in a way that lets a later bind bypass this gate. E3 trusted pre-write intent and effect reconciliation, separate provider-role recovery and the full graph crash matrix remain distinct unmet gates.

Focused controlled proof uses actual durable storage, disposable host bytes and parent-confirmed process termination/fresh PIDs across mapping-before-seed and seed-before-reply windows. Preserve original IDs, roots, taskContext, counters and retained baseline across repeated restore, including source/admitted revisions that differ and settled patched bytes. Interrupted effects remain blocked with charges/holds and no patch, mirror, command, new seed or continuation. Challenge corruption, foreign identity, catalog/profile/pin drift, missing baseline/copy, links/root substitution and concurrent conflicting publication. Independent candidate-bound merger verification, scoped quality/context checks and exact-head emitted CI remain required. No external-owner signature, Docker/provider recovery, full T032 or G-RESTART acceptance is asserted; T032 remains unchecked.


## T032 W1 integration and review corrections — 2026-12-08

The existing user release to construct the remaining T032 gates covers the bounded corrections to the admitted-copy slice identified by exact-head CI and the accumulated review. The correction retains the original mapping, task, baseline, owner, budget and no-continuation contracts. Its eight implementation/test paths are the W1 runtime modules and tests plus supplied-review stage/cleanup and task-binding compatibility. No E1 lookup, UC-01, Docker-manager, canonical port or production-default change is included.

Restore-only refusal must not claim an assembly. Only the trusted default temporary root is canonicalized; omitted expected copy-parent constraints reuse the recorded parent, while explicit constraints and directory identity checks still apply. Source reuse retains initial admission entry, byte and deadline bounds. Existing ancestors are validated before retained-directory creation. Mapping publication uses existing bounded dead-owner lock recovery and distinguishes definitely absent from committed-or-unknown publication before deleting a copy. Missing recorded copies retain the existing safe refusal; unexpected infrastructure exceptions propagate. Failed workspace release preserves host evidence.

Parent-confirmed process barriers must occur after mapping commit but before mapping-lock release and after durable seed writes but before the transition reply. The interrupted-effect fixture must preserve the complete prepared task, required checks and approved-plan bindings before actual claim/begin/patch. Compatibility tests preserve catalog-drift refusal instead of changing runtime pins. All nine CodeRabbit comments and SPEC-ACC-004/005/006 map to this correction; source completion is not behavioral acceptance. Prior timeout/failure evidence remains retained. Exact-head emitted CI and independent merger verification remain required; full T032 and successor gates stay unchecked.


## T032 strict surviving-volume measurement prerequisite — 2026-12-08

Under the user’s release to implement the remaining T032 gates ourselves, construct the smallest independent W2 measurement prerequisite through the existing Docker lifecycle controller. Scope: `src/foundation/docker-controller.ts`, a cohesive `docker-repository-measurement.ts` helper and focused `tests/runtime/unit/docker-repository-measurement.test.ts`. A controller method measures a caller-selected existing canonical volume read-only and computes the established complete regular-file tree digest from actual bytes rather than accepting a resolver-supplied revision. It does not register a workspace, set revisions, seed tasks, attach runnable ports, mirror/fill files or alter existing snapshot callers.

Use the pinned profile, existing structured helper runner and finite process/output limits. Confirm volume existence through strict inspection before invoking a helper. Reject file/directory links, special entries, duplicate or unsafe paths, invalid/colliding encodings, malformed/truncated output and bounded-read failures; do not silently project away entries or retain raw file contents in failure text. Byte-derived observations confer no ownership, continuity, fence, quiescence, lease, reconciliation or continuation authority. In particular, daemon volume deletion/replacement races cannot be made atomic by inspection plus mount: durable exclusion and volume-incarnation validation remain prerequisites for restart admission. This method is not wired into restart or production dispatch and must not be advertised as preventing such races.

Focused TDD exercises the public controller method with a declared structured-spawn seam, independently known file/tree digests, read-only argv/profile constraints and zero forbidden calls on refusals. Source/emitted evidence is controlled; actual Docker/process restoration, durable owner fencing/quiescence, W2 runnable composition, E3, full T032 and G-RESTART remain separate open gates. Independent candidate-bound merger verification and exact-head CI are required for this component. No owner signature or task checkbox is supplied.


## T032 measurement copy-up correction — 2026-12-08

The existing strict observation-only construction release includes SPEC-ACC2-001 from the accumulated review. Docker may initialize an existing empty volume from image mountpoint content before a read-only helper starts. Disable this only for measurement through an optional internal Docker mount no-copy field, the shared argv formatter, measurement helper and focused public-controller tests. Existing snapshot/mirror/command callers keep their default argv behavior; no canonical port, runtime binding, owner semantics or production default changes. Controlled TDD models daemon copy-up at the declared StructuredSpawn seam, requires volume-nocopy on measurement and verifies legacy callers remain unchanged. The coordinator performs this small correction directly, with separate final merger/CI verification and original review evidence retained. Actual Docker continuity, fencing, quiescence and full W2/T032/G-RESTART remain unproved.


## T032 initial workspace-owner reservation prerequisite — 2026-12-08

Under the user release to construct remaining T032 prerequisites, add a host-composition-only immutable initial workspace-owner reservation in `real-tier-workspace-owner.ts`, integrate it before initial create/fill or same-assembly resume in `real-tier-workspace.ts`, and assert ownership before exported mirror effects. Use the actual selected DurableStore and task owner lock with coherent validated task/control reads. Bind exact task/run/workspace/repository, trusted W1 preparation and profile/image/host identity, deterministic volumes and the actual executor adapter/incarnation/generation. Publish before allocation; only the exact issuing incarnation is idempotent. Any foreign or fresh assembly refuses without create/fill/view/command/removal or task/accounting changes, even after process death or lock recovery. A losing gate stays outside allocation cleanup. Corruption, links, drift and uncertain publication fail closed; preserve committed reservations after failures. No public release, transfer, generation advance or PID-based takeover is introduced.

This registry excludes contenders using the same canonical selected store. It does not fence other stores, direct foundation callers or already-issued capabilities, establish container quiescence/volume incarnation, or permit runnable restart. W1 fresh-assembly refusal remains intact. Focused public composition and parent-confirmed child termination tests use a declared controlled Docker substrate; only actual DurableStore/process boundaries are real. Preserve existing successful same-assembly behavior and evidence/accounting, defer broad/compiler/emitted suites to exact-head CI, and require independent candidate-bound merger verification. Full W2, E3, provider recovery, T032 and G-RESTART remain open; no external owner signature or task completion is recorded.


## T031 fixed command-failure observation codes — 2026-12-08

The retained diagnostic03 campaign at accepted c2f698b8 records a native executor rejection before return, but no specific reason. Continue the authorized passive harness observation work in only the security observer and focused public-route diagnostics test: recognize a finite explicit allowlist of existing executor/controller error-code prefixes from a native Error own data-message descriptor, and retain only the fixed recognized enum. Unknown values keep their previous observation shape. Never invoke name/message/stack/code getters, inspect arbitrary thrown objects/proxies, retain raw message suffixes or change return/throw identity, calls, arguments, callbacks, completion, budget, settlement or judging behavior. Focused controlled tests prove recognized prefixes, near-match refusal, hostile and private throws, both observation phases and unchanged successful calls. No new production src behavior, actual executor cause, completed command, containment, C11 or T031 acceptance is implied; separate merger and exact-head emitted CI remain required.


## T032 workspace-owner supplied-state compatibility correction — 2026-12-08

Exact-head CI at947f43ae and refreshed d2327499 identifies two previously accepted W1 supplied-state bindings rejected by the new initial-owner supplement. The canonical durable transition intentionally leaves control.json absent for a default unbound seed with no authority; StatePortStore.readControl uses DEFAULT_CONTROL for that absence and validates every present record. Preserve that existing owner semantics in the supplement under the same task lock, while retaining strict path/link/corruption checks. Missing ownership mappings/recipient assertions still refuse; an absent optional unbound control head is not a fabricated authority. No default head, control, task, allowance or approval is written, and no command/continuation authority is inferred.

The coordinator repairs the helper and adds before/after control-file absence assertions to the two accepted supplied-state cases in uc03-real-tier-admitted-tree.test.ts. This extends the active worker ownership by that test path only. All original exclusion, process-boundary and exact-head CI criteria remain required. The original Windows IPC deadlines and both failed CI artifacts remain retained; no equivalent local process retry, broader suite or longer limit is authorized. Scoped formatting/lint and new exact-head emitted CI plus independent merger verification determine the corrected candidate; no full W2/T032 or owner signature is claimed.


## T032 separate coder and reviewer provider hold proof - 2026-12-08

Under the existing user release to construct remaining T032 prerequisites, implement a bounded harness-only C15 component in two new paths: tests/runtime/integration/uc03-provider-reservation-restart.test.ts and tests/runtime/support/uc03/provider-reservation-restart-child.ts. Use actual selected DurableStore, task-bound DurableStatePortV02, HostModelPortV02 and the runtime reviewer wrapper, with explicitly controlled admission and injected never-network fetch/response. No production runtime, canonical owner, existing test, campaign, task ledger or acceptance predicate changes are released by this slice.

For each role independently, parent-confirmed barriers and external termination must cover committed reservation/attempt before transport, confirmed dispatch with response pending, and validated usage before first outcome delegation. Wait for child termination and restore a different PID over the same store. Preserve exact request/context/configuration/pricing/task/run/workspace identities, claim/attempt status, all token/cost reservations and reviewer iteration charge, conservative holds and persistent hashes. Fresh owners observe explicit no-outcome through E1, refuse old and otherwise-valid fresh requests while the claim is open, and perform zero extra transport or reservation writes. Separate matched fresh-task controls must dispatch and settle for both actual ingress roles. Never promote dying-process usage IPC to recovery authority or infer non-dispatch from missing confirmation.

This proof stops at preserved open attempts and charged reservations; it adds no provider uncertainty recording algorithm, usage/billing lookup, refund, replay, release, transfer, fencing advance, workspace continuation or new owner API. Evidence tier is actual OS process and selected durable store with controlled admission/provider fetch, not actual provider execution. Use focused TDD and bounded local checks; after any inconclusive timeout stop equivalent local retries and defer to exact-head emitted CI. A separate frozen-candidate merger must validate behavior, scope and CI. Full C15/T032/G-RESTART remain unchecked and unsupported provider reconciliation remains explicit.
