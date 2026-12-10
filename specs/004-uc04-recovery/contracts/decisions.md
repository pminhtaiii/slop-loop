# Decisions, Provenance and Release Gates: UC-04

## Authorization and source baseline

The 2026-10-21 request authorizes reading, authoring, validation, independent planning reviews, a new feature branch, scoped commits and paired PR publication against development. Its final explicit publication instructions supersede its earlier no-push/no-PR sentence for this documentation assignment. It authorizes no runtime/test implementation, foreign feature edits, capability promotion, issue changes or merge.

The user subsequently stated: “21/10/2026 12:28, Thanh Tân nhờ tôi viết spec giúp cho UC4”. Record this as user-relayed authoring delegation from Thanh Tan, at 12:28 Asia/Saigon (session timezone). It is not direct owner contact, acceptance of this new package, production selection or implementation authorization.

Authoring branch: `feat/037-uc04-recovery-spec`, created from fetched public development `c0adbe1b80229609cdfcbfdde7f8cfd51a60d205`. Local branches, both live head inventories and paginated all-state PR histories were inspected on 2026-10-21. Identifier 034 is used by UC-01, maximum observed was 036; 037 was unused. No UC-04 artifacts existed under `specs/` at that base. The read-only UC-04 assignment returned `NEEDS_PLANNING`, owner Thanh Tan; that report grants no authority. Before publication, public PR #77 was observed merged externally; this branch fast-forwarded to public development `7b6f83190ca9bebccb11266d7f3654f5909f797b`. The fetched public and submission development tracked trees then matched exactly, permitting a paired diff confined to these UC-04 artifacts. This assignment performed no merge of a PR or write to either base.

## Existing agreements reused without expansion

| Source | Established boundary | Evidence limit |
|---|---|---|
| [ADR-0007](../../../docs/adr/0007-uc04-task-pause-and-recovery-foundation.md), accepted 2026-10-20 Asia/Saigon | Scripted foundation first; task pause; bounded in-flight completion; early-resume refusal; deliberate pause survives restart; validated automatic recovery; drift reassessment; safe requested status; inspectable local history | Planning behavior, not implementation or backend selection |
| [UC-03 decisions](../../001-verified-code-repair/contracts/decisions.md), user confirmation 2026-10-16 | v0.1 shared ownership: Thanh Tan `src/persistence/`, StatePort/accounting/recovery; Tai contracts/execution/verification; Trong Tan approvals | Historical agreement on that contract, not this extension or adapter delivery |
| [UC-03 interfaces](../../001-verified-code-repair/contracts/interfaces.md), canonical schema 0.1.0 | CAS, atomic multi-budget reservation, stable request identity, original pricing, charged uncertainty, command-view identity; both model roles | Pure validators/mock checks do not prove durable behavior |
| [UC-05 decisions](../../003-uc05-human-approval/contracts/decisions.md), confirmation 2026-10-19 | User-relayed three-owner agreement: companion control/journal/claim transactions, epoch fencing, immutable resolution and exact-digest renewal | Reuse `uc05-approval/0.1-draft`; do not infer agreement on deliberate-pause representation |
| [UC-05 interfaces](../../003-uc05-human-approval/contracts/interfaces.md) and [data model](../../003-uc05-human-approval/data-model.md) | Store atomic pending+pause, resolution, stale-pending replacement and directions; shared epoch/claim linearization; no runnable gap | UC-05 owns decision validity, not storage; real adapter/restart gates remain |
| [ADR-0004](../../../docs/adr/0004-uc03-adaptive-workflow-and-replan-limit.md), [ADR-0006](../../../docs/adr/0006-uc05-cli-and-human-control.md) | UC-03 strategy/replans; UC-05 human control, pending/rejection stop, fresh binding | UC-04 stores accounting/control, does not extend those workflows |

## Conflicts and evidence hygiene

- AGENTS.md restricts UC-03 to Phase 2 while its decisions/spec/ledger record Phase 3 authorization. Do not resolve this by choosing the broader grant. UC-04 references only stable contract semantics; any UC-03 implementation/integration release requires owner reconciliation of that conflict.
- Initial IDE branch `feat/033-uc05-exact-plan-binding` at `ac6e09b` contained UC-05 amendments absent from the initial public development snapshot. Those record T011–T013 and T025–T027 local checks. They subsequently arrived through externally merged public PR #77 and the fast-forward above, not as authored UC-04 changes. Their local evidence still proves no durable delivery; inspect exact dependency revisions before integration and retain source authorization boundaries.
- The delegation map says UC-04 artifacts are “Not created”; this was true at the base. This draft does not change that row to approved. The assignment report may continue `NEEDS_PLANNING` until an authorized context update links approved artifacts.
- The constitution is an unratified placeholder. Existing AGENTS/context/ADRs govern; no artificial constitution pass or owner approval is recorded.
- User scope restricts the PR to UC-04 feature artifacts. The usual plan-skill AGENTS managed-block update is therefore deferred, as are delegation/context edits. The ignored `.specify/feature.json` selects this feature locally. Context review must record no runtime capability change.

## Open decisions and external gates

These are explicit release dependencies, not silently resolved defaults. The backend-neutral proposal can be reviewed/published while implementation readiness remains closed. No unresolved choice is deemed approved by a clean marker scan.

| Gate | Required decision/evidence | Accountable owner | Release affected |
|---|---|---|---|
| G-AUTH | Explicit phase/task authorization and confirmed public test seams | User with Thanh Tan | Every ledger task; all currently unauthorized |
| G-EXTENSION | Review this logical recovery extension: independent deliberate-pause record, compatibility mapping, exact method/receipt schemas and detailed owned paths | Thanh Tan + Trong Tan + Tai | T002 onward; no new canonical/approval modes by assumption |
| G-STORE | Select storage/checkpointer and crash/concurrency transaction design, durability acknowledgment, supported local host, schema/migration/corruption policy and storage isolation | Thanh Tan, Tai for shared composition | T004 and all durability claims |
| G-CONTROL | Select trusted UC-04 pause/resume/status surface and authority; agree composition with UC-05 direction semantics | Thanh Tan + Trong Tan + Tai | T007 and real control integration; no invented CLI grammar |
| G-PROFILE | Explicit finite bounds, pricing/config identity, artifact/redaction/access profile; authorized increase protocol | Owning foundation/policy owners with Thanh Tan | Real budgeted actions; fixture values are not defaults |
| G-RETENTION | Local inspection/deletion authorization, format and mechanics protecting unresolved data; no automatic TTL selected | Thanh Tan + project owner | Deletion/history lifecycle; read-only inspection can precede it |
| X05-GATE | Actual UC-05 validity/decision/control adapter and ledger/revision evidence | Trong Tan | Integrated approval cases; scripted seam does not deliver this |
| X03-ADMISSION | Actual shared task-wide provider/tool/reviewer admission, executor fencing/reconciliation, current repository/view and verification evidence; UC-03 authorization conflict resolved where relevant | Tai | Real integration and feature workflow |
| G-FEATURE | Separately approve representative integrated feature input/strategy/completion contract and shared paths | Thanh Tan + Tai + Trong Tan where approval changes | Later feature-workflow phase, no implementation tasks released here |
| G-MEMORY | Separately specify cross-task repository knowledge, stale checks and user lifecycle | Thanh Tan + project owner | Later memory phase; not claimed by compaction |

## Recorded authorizations and implementation selections (2026-10-21)

On 2026-10-21 (Asia/Saigon), the user authorized execution of Phases 1 through 7 (Tasks T001 through T012) on branch `feat/037-uc04-recovery-spec`:
- **G-AUTH**: Full authorization granted for T001–T012 under TDD.
- **G-EXTENSION**: Confirmed logical recovery extension `uc04-recovery/0.1-draft` and paths in `src/persistence/` (`contracts.ts`, `store.ts`, `recovery.ts`, `task-control.ts`, `accounting.ts`, `inspection.ts`), test paths in `tests/runtime/uc04/`, and support paths in `tests/runtime/support/uc04/`. Independent deliberate pause record is composed via sidecar, preserving canonical UC-03 and UC-05 companion contracts without altering foreign files.
- **G-STORE**: Selected durable atomic file-backed JSON store adapter (`DurableStore`) with atomic temp write + rename, checksums, CAS versions, and coherent checkpoint directory layout (`.slop-loop/state/` or injected test root).
- **G-CONTROL**: Deliberate pause / resume / task status interface defined behind `src/persistence/task-control.ts` interacting with `ApprovalStore` without modifying UC-05 mode enums.
- **G-PROFILE**: Test profile with explicit finite token/cost/repair limits and pricing identifiers registered in `tests/runtime/support/uc04/scenarios.ts`.
- **Public test seams**: Confirmed public exports in `src/persistence/` and controlled ports in `tests/runtime/support/uc04/controlled-ports.ts`.

Review quality, contract agreement, adapter evidence and implementation authorization are four separate facts.

## Recorded shared adapter implementation and integration (2026-10-28)

On 2026-10-28 (Asia/Saigon), Phase 7 Tasks T013 and T014 were completed on branch `feat/uc04-shared-adapters` and integrated:
- **T013 (Shared Adapters & Recovery Integration)**: Implemented `src/persistence/adapters/` providing `DurableApprovalStore` for UC-05, `AccountingRecoveryAdapter` for UC-01 intake, and `RepairAccountingAdapter` for UC-03 repair/replan tracking. `tests/runtime/uc04/integration.test.ts` is Level 1 local simulation, not restart evidence: its crash is an in-process thrown error. Restart evidence under `contracts/acceptance.md` is carried by T012's `tests/runtime/uc04/restart.test.ts` (4 distinct PIDs, exit 137) alone.
- **T014 (Handoff & Evidence Records)**: Scoped recovery handoff recorded; all 14 UC-04 tasks marked complete. Contributor quality gates, context checks, and test runner pass cleanly.

## Recorded review corrections (2026-10-31)

The 2026-10-31 independent review of the integrated foundation and shared adapters raised nine findings (STD-001–003, SPEC-001–006) against candidate `d07ea86`. The user instructed corrections under the existing G-EXTENSION and G-STORE selections; no new gate was opened and no gate above is marked satisfied by this work.

Corrections landed as `7c6b19a` on `feat/uc04-recovery-hardening`, inside the already-confirmed `src/persistence/` and `tests/runtime/uc04/` paths:
- Unsafe storage identifiers are rejected before IO, with canonical containment checked at store initialization. `approval-events.ts`, `contracts/control-inputs.ts` and `contracts/validation.ts` were added to keep each implementation file under the repository size gate; no new capability was introduced by the split.
- Operator refusals no longer create control state, and persisted decision events are validated and bound to the requested task.
- Reservations persist through a budget journal before acknowledgement; the replan high-water mark is restored so reconstruction refuses a fourth replan.
- Recovery prefers newer persisted state over a stale checkpoint, requires predecessor evidence (revalidated after restore), compares branch and content digests, holds unresolved reservations behind a durable uncertain claim, and certifies completion only from a verified outcome.

Evidence tier: mock and focused only. Focused UC-04 tests 140 passing, the UC-01 cross-suite check 356 passing, and the full runtime lane 2,106 passing with 0 failing and 4 pre-existing skips at `7c6b19a`. No kill-window, real provider, shared-admission or production durability evidence was produced. `charge_as_consumed` still depends on caller-supplied `confirmedOutcomes`, and recovery has no epoch allocator. These corrections do not certify full UC-04 acceptance, do not release Phase 5 successor work, and do not establish X03-ADMISSION, X05-GATE or G-FEATURE.

The sentences above describe individual functions, not the composed recovery path. An independent re-review (`.agent-work/2026-10-31/01a19066-3109-7cb3-9e58-dd04ba36a166/reviews/findings.md`) showed that recovery did not read the journal at all, so adapter reservations were invisible to it; that reconciled ledgers were never written back, so a restoring adapter resurrected stale ones; and that a persisted `verified` record certified completion without any verification call. Those, plus eight further findings, were addressed in a follow-up batch, which itself introduced three defects corrected in turn: the ledger merge double-charged a settled reservation and resurrected it; every adapter `commit` wrote the shared tracker's entire ledger set into the per-task journal, so one task's reservations were charged against another; and the journal was rewritten from a stale pre-merge snapshot whenever one existed, clobbering its `runId` and `replanCount`. The merge is now a version-wins overlay, both adapters filter reservations by owner, and recovery skips the write when the merged set is unchanged. Focused UC-04 evidence is 165 passing tests, all mock and focused; the earlier 140-passing figure describes `7c6b19a`, not the current candidate. One finding remains open and bounds what may be claimed: SPEC-C-006 — journal writes are unlocked full-snapshot overwrites, so concurrent adapters can erase each other's reservations and no multi-process, exactly-once or production-durability claim is supported.

## Recorded Phase 8 authorization and extensions (2026-11-11)

On 2026-11-11 (Asia/Saigon), the user authorized execution of Phase 8 Tasks (T015 through T018) on branch `feat/uc04-checkpointer-and-cli`:
- **T015 (Close SPEC-C-006)**: Implement retry-capable file locks (`withLockRetry`) and atomic `mutateBudgetJournal` in `src/persistence/store.ts` and `src/persistence/accounting.ts` to ensure concurrent adapters and multi-process runs cannot overwrite or erase budget reservations.
- **T016 (LangGraph Checkpointer)**: Implement `DurableCheckpointSaver` in `src/persistence/adapters/langgraph-saver.ts` extending official `@langchain/langgraph` `BaseCheckpointSaver` backed by `DurableStore`.
- **T017 (Operator Task Control CLI)**: Provide terminal CLI `src/persistence/cli.ts` supporting `status`, `pause`, `resume`, `compact`.
- **T018 (Evaluation Benchmark)**: Provide evaluation runner in `scripts/eval/uc04-eval.mjs` executing randomized recovery and compaction benchmarks with structured JSON metric reporting. G-MEMORY (cross-task repository memory) remains deferred pending coordination with UC-03.

## 2026-12-09 correction release and acceptance reassessment

The user explicitly requested latest-development update and repairs within UC-04, UC-06 Phases 4–7 and UI, prioritizing lost reservations/UI security, tests, ledger/context refresh, commits to slop-loop and paired draft PR publication to submission; no merge. This releases the correction batch against development a7e18604, including actual UC-04 accounting adapters, journal/lock/recovery and their focused tests/benchmark. Public existing adapter/store/HTTP test seams from the reviewed defects are in scope. Shared owner interfaces and acceptance oracles remain unchanged.

The audit reproduced A100/B200/A300 leaving only 400 tokens in two reservations: T015's helper was not used by adapter commits. Independent merger verification of runtime `5de9b44d` now closes T015/SPEC-C-006 at the exercised controlled scope: whole-operation fresh-journal locking in the actual UC-01/UC-03 adapters, cached and separate-process contenders, stale-lock exclusion, settlement and zero-effect refusal witnesses. Worker source 94/94, integrated source/fresh emitted 201 pass/2 prerequisite skips each, and independently driven source/emitted probes passed. This is no general exactly-once or power-loss guarantee. T012/T013/T014/T018 full acceptance is reopened: process-local reconstruction and a narrow process witness cannot satisfy every original window or actual UC-05 integration. Keep historical receipts with their evaluated revision. The current batch can publish scoped fixes without claiming those full milestones. No live-provider, independent quality, generic feature/memory or merge authority is inferred.

## 2026-12-10 UI-local maintenance release

The user explicitly authorized fixing three verified local UI defects, source/fresh emitted checks, ledger/context refresh, a scoped slop-loop commit and update of existing paired draft PRs436/419, no merge. The approved public seams are the existing workspace status/recovery/task-control HTTP endpoints with controlled local store fixtures. Review status skips malformed JSON/invalid owner records, counts valid observations, and selects the newest ten by mtime with deterministic ties; malformed recovery requests return400 before store initialization through the existing owner validator; missing task actions return404 TASK_NOT_FOUND from a structural existence check, while existing-task conflicts remain409. No shared-store or CLI-owner contract is changed. UC-04 T012, T013, T014 and T018 remain unchecked; this maintenance supplies no new foundation-matrix, integrated-restart or benchmark acceptance.

## 2026-12-10 six-finding CodeRabbit correction

The user expressly authorizes fixing all six validated local deep findings (two major), source/fresh emitted verification, a local CodeRabbit deep rerun, ledger/context refresh, a slop-loop commit and update of the existing paired draft PRs, plus a public CodeRabbit review request; no merge. Replan restoration preserves the per-task maximum of known, journal and caller counts; stale cap refusals create no reservations. Proxy failure terminates partial responses and returns502 before headers. Review inspection uses asynchronous bounded reads and only ten retained summaries with accurate valid/skipped counts; chronology tests place newest records beyond the lexical first ten. Embedded console tokens are passed per instance without environment mutation; workspace tokens require printable ASCII excluding spaces. Focused source 111 pass/0 skip and freshly built emitted 111 pass/0 skip; immutable commands, RED/GREEN and scoped mutation artifacts are retained in `.agent-work/2026-12-10/coderabbit-six-fixes/`. Independent merger, two-axis review, local deep rerun and exact-head public CI are separately retained contributor gates, not full-feature acceptance. Existing public accounting/workspace HTTP seams and narrow instance-scoped console token forwarding are in scope; no canonical owner contract or acceptance oracle changes. UC-04 T012–T014/T018 and UC-06 T011–T013/G-QUALITY remain open.

## 2026-12-10 deep-rerun minor follow-up

The completed41-file local deep rerun found no recurrence of the six corrections and three additional minor oracle/documentation defects. Validated scoped follow-up fixes expected settlement exposure from the unchanged pre-persistence fixture2800 (lost2000consumed with800pending now reports2000loss and failure), supplies emitted Phase6 commands and corrects historical SC-006/quality wording to partial controlled evidence. The follow-up benchmark/Phase6 group passes14 tests with2 explicit prerequisite skips in both source and fresh emitted; source/emitted commands, exact oracle RED/GREEN and isolated mutation assertion kill/restoration are retained in `.agent-work/2026-12-10/coderabbit-six-fixes/`. Original six-fix111/111 evidence remains associated with its unchanged source inputs and evaluated1f38d7fc; no live provider/independent quality or full restart acceptance is inferred. UC-04 T012–T014/T018 and UC-06 T011–T013/G-QUALITY stay open; paired draft updates/public review remain authorized, no merge.
