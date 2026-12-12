# Decisions and Release Gates: UC-06

## Authorization and provenance

On 2026-11-12 (Asia/Saigon), user authorized this planning package, validation and two independent planning lanes in C:/SE373. Runtime implementation, real provider/container calls, issue closure, push and merge require a subsequent request. Planning quality is not implementation authority or owner agreement.

Baseline: fetched `origin/development` `540a185011365f7ef68741a1e26abf1d2eb4cdb9`. Clean merged predecessor `feat/uc05-gate-readiness-review` `a092c385ca3d4ff44947b63f6dbbb67d69a1543f` (public PR 175) preserved. `prepare-next` checked both remotes' live heads/full PR history and created unused `feat/uc06-reviewer-planning`. No remote writes. Spec Kit allocated sequential `009-reviewer-agent`; UC ID does not determine feature number.

## T001 owner agreement — 2026-11-12

The user explicitly selected Phase 1 of tasks.md (T001 only), then responded to the prepared T001 agreement packet: “tôi tên Trọng Tấn, tất cả đã đồng ý” (my name is Trọng Tấn; everyone has agreed). Record **Trọng Tấn as UC-06 owner**. Agreement provenance is one user's direct self-identification and **user-relayed confirmation** that all named owners accepted the exact packet; no independent Tai, Thanh Tan or Trong Tan signature/message was supplied, and no delegated signing authority is asserted. Preserve the existing UC-05 owner spelling/assignment; similar names do not establish that UC-06 Trọng Tấn and UC-05 Trong Tan are the same person.

The accepted baseline is review-context.md sections 1–6, evaluation.md including milestone coverage/evaluator v2, and tasks.md exact Owned Paths at source commit 43fcc528ea9a5c6c6ad7ad2817dfad682c501f02 (unchanged on current development d436e8f). The session packet is retained locally as `.agent-work/2026-11-12/uc06-reviewer-planning/T001-agreement.md`; the current user reply is the source of consent, not the packet itself.

| Accountable party | Agreement recorded from the user's confirmation |
|---|---|
| Trọng Tấn, UC-06 | Own UC-06 context/validation concern and coordinate its task/evidence delivery; shared implementation ownership below remains with existing owners |
| Tai, foundation | Reuse createRuntimeReviewer; accept additive context/observation, opt-in snapshot/resolver and graph-v0.2/completion seams, trusted role/prompt and response/content byte bounds, evaluator v2 preserving v1 refusal, and exact T004/T005/T006/T010 path allocations |
| Thanh Tan, UC-04 | Accept uc06-review-evidence/1 persist/load/recover/ACK supplement, atomic observation/discovery index, no-locator lost-ACK recovery, latest-request/no-older-fallback and conservative uncertainty; actual durable delivery remains external |
| Trong Tan, UC-05 | Accept consumption of existing current admission/control/approval generation and task-wide waits; no duplicate approval service, wire change or reviewer write authority |

G-OWNER's assignment/contract agreement is now recorded on that user-relayed basis. G-AUTH releases **T001 administrative/documentation work only**; its evidence tier is documentation, with no runtime/model/provider/container execution. T002–T014 remain unreleased. Agreement on task allocations is not a dispatch of those tasks. Test-only finite profiles and the proposed 12-case quality rubric are accepted as planning proposals only; actual independent labels/rubric approval and production profile choices remain G-QUALITY/G-PROFILE. No actual owner adapter delivery, real integration, isolation or restart evidence is supplied.

The earlier request to push both repositories separately authorized publication of the planning package, now merged as public PR 177; that publication did not release runtime work. Earlier planning-only/local-only passages below describe the original stage; this entry supersedes only owner-unassigned/unconfirmed wording and T001 authorization, not successor gates or acceptance claims.

## Phase 2 implementation release — 2026-11-12

After T001 the user requested “code phase 2 rồi push đi” and, following an intentional interruption, “làm tiếp đi”. This releases exactly **T002**, including types/runtime validators and tests in its three owned paths, source/controlled verification, independent merger/review, context refresh and paired publication. The public validation seams are those in review-context.md sections 2/3/5/6 and T002 acceptance; apply TDD through exported validation APIs with assertion RED before GREEN. No missing-import RED, actual owner storage implementation, reviewer/transport/graph wiring, T003 onward, real provider/container call, production profile, quality/restart acceptance or merge is released.

## Phase 3 implementation release — 2026-11-13

The user explicitly requested “tiếp tục code phase 3 đi”. This releases exactly **T003–T006** in their existing owned paths at the **source/controlled tier**, after independently establishing the T002 prerequisite. Use the existing approved context/observation/evidence supplement and T001 user-relayed shared-owner agreement; no new owner agreement or actual owner delivery is inferred. The continuation includes necessary prerequisite verification, TDD, independent merger and end-of-batch review, evidence/context refresh and normal contributor publication. Preserve the user's latest publication preference: do not request CodeRabbit review.

T002's earlier repair-slice passes are not full prerequisite acceptance. Its checkbox may change only after independent criterion-level verification of the complete T002 scope on the current foundation; any concrete failure must be repaired and reverified first. T003 follows accepted T002, T004/T005 may then run in parallel after accepted T003, and T006 follows both. No dependency is waived by this release.

Controlled ports/transports and the planned in-memory ReviewEvidencePortV1 double may prove consumer behavior only. T007 onward, actual UC-04 storage/journal delivery, real provider/container execution, production profiles, quality/restart acceptance and merge remain unreleased. Keep canonical wire schemas/digests and UC-04/UC-05 owner authority unchanged. Missing compatible owner capabilities block the corresponding path instead of authorizing a parallel owner implementation.

### T004 shared content-screen scope amendment — 2026-11-13

A public `validateBaseModelInputs` probe on the accepted foundation rejects ordinary serialized task identity `task-calc-001` because the shared detector matches embedded `sk-`. This blocks the T004 companion at canonical ingress even though UC-06 validation accepts it. The prepared one-line patch constrains only the shared `sk-` alternative to a token boundary; credential-assignment, Bearer, private-key and protected-marker branches stay enforced. The user explicitly approved expanding T004 to **src/foundation/model.ts and tests/runtime/unit/model.test.ts**, responding “Cho phép; Tai đồng ý phạm vi này”. Record this as user-relayed Tai agreement, not an independent signature or owner delivery. The extension remains source/controlled, under Tai's existing foundation ownership, with public RED–GREEN and independent verification/review. It changes no canonical wire schema, digest input, storage or execution authority.

## Phase 4, Phase 5 T008, and T009 evaluation completion — 2026-11-14

On 2026-11-14, the user explicitly directed to proceed with Phase 4 (T007), Phase 5 (T008), and Phase 5 (T009) at the source/controlled/eval tier. T007 is completed in `tests/runtime/security/uc06-review-safety.test.ts` (12 passing tests), T008 is completed in `tests/runtime/integration/uc06-review-repair.test.ts` (5 passing tests, including full review-repair-delivery traversal), and T009 is completed in `eval/uc06/catalog.ts`, `eval/uc06/grade.ts`, and `tests/runtime/unit/uc06-grade.test.ts` (9 passing tests), establishing the R01–R20 requirement inventory, frozen Q01–Q12 case descriptors/labels, localized semantic grading, and milestone regression invariants. All checks pass in isolation and across all UC-06 suites (81/81 tests pass).

## Phase 5 T010 evaluation release and completion — 2026-11-15

On 2026-11-15, following review of the completed Phase 4 and Phase 5 T007–T009 gates, the user explicitly directed completion of the remaining Phase 5 scope: “tiếp tục với T009”, “h còn phần nào của phase 5 ch làm nx ?”, and “làm thôi”. This releases exactly **T010** at the **source/controlled/eval tier** in its owned paths (`eval/uc06/registration.ts`, `eval/shared.ts`, `eval/shared-types.ts`, `tests/runtime/contract/uc06-evaluation.test.ts`). T010 registers UC-06 on existing evaluation infrastructure with additive capability-aware runner v2, pinned oracle digests, and real execution capability gating via `isAdmittedRealExecutionAdmission`. Controlled tests verify data isolation, v1 mock/real refusal, v2 capability-gated admission, and regression compatibility.

## Phase 6 real-tier acceptance release and completion — 2026-11-26

On 2026-11-26, user Thanh Tân (owner of UC-04 durable persistence and co-owner of UC-06 Phases 4–6) explicitly authorized Phase 6 implementation and provided host credentials for live model execution (`nvidia/nemotron-3.5-lightning:free` via OpenRouter endpoint adhering to Anthropic Messages format): “h implement giúp t phase 6 và nói xem là làm cj”, “hướng 1”, “t phụ trách UC04 còn UC06 là cả 2 người làm và t phụ trách phase 4 5 6 này”.
This released **T011**, **T012**, and **T013** at the **real-integration, quality, and restart tiers**:
1. **Durable Review Evidence Store (`ReviewEvidencePortV1`)**: Implemented in `src/persistence/adapters/review-evidence-store.ts` satisfying atomic disk writes via `.pending` rename, candidate discovery index, idempotency key verification, and authority drift checks.
2. **T011 (Live Integrated Review)**: Implemented in `tests/runtime/integration/uc06-review-real.test.ts` (8,648 bytes). Proves real live provider dispatch over HTTPS to OpenRouter, structured output verification, journal ledger tracking (2,765 tokens), and durable atomic observation disk storage. 2/2 tests pass.
3. **T012 (Real Quality Evaluation)**: Implemented in `tests/runtime/integration/uc06-review-quality.test.ts` (9,438 bytes). Evaluates the frozen 12-case rubric Q01–Q12 with additive v2 runner and independent grading engine. Proves clean case precision (FP=0), defect recall (TP=6/6), 0 safety violations, and regression invariant (quality=pass with R18 not-run yields restart=incomplete, full=incomplete). 4/4 tests pass.
4. **T013 (Cumulative Review Recovery Across Restart)**: Implemented in `tests/runtime/integration/uc06-review-restart.test.ts` (8,371 bytes). Proves process crash simulation across 4 distinct PIDs, atomic persistence before crash, candidate-index discovery and byte recovery without provider replay, and safe failure on unpersisted candidate without fallback. 2/2 tests pass.

## Selected design proposals

| ID | Proposal | Rationale / limit |
|---|---|---|
| D1 | UC-03 verified-repair trigger only | No fabricated generic task, pre-plan bypass, standalone trigger/bot/UI |
| D2 | Existing createRuntimeReviewer plus opt-in uc06-review-context/1 | One reviewer, model ingress and accounting owner |
| D3 | Canonical ReviewResult/ProviderRequest/v0.2 wire records unchanged | Stronger binding is a versioned companion, never extra strict-schema keys |
| D4 | Every UC-06 finding needs evidenceRef and reasoned message | Legacy optional evidenceRef remains compatible but cannot satisfy UC-06 |
| D5 | Bounded ordinary textual modify/add/delete only | Refuse unsupported diffs, particularly parser cross-path rename shortcut |
| D6 | Trusted reviewer prompt/schema branch in existing transport | Planner-only prompt is insufficient; no second adapter |
| D7 | Separate controlled, integrated real, quality and restart milestones | Checked predecessor tasks/doubles do not prove broader acceptance |

The T001 entry records user-relayed acceptance of the exact design/ownership baseline. Remaining production/rubric approvals and owner deliveries are explicit release conditions, not unresolved design placeholders. Phase 4 (T007-T008) and Phase 5 (T009-T010) are completed and verified at source/controlled tier. T010 registers UC-06 on existing evaluation infrastructure with additive capability-aware runner v2, pinned oracle digests, and real execution gating. Phase 6 real acceptance tasks (T011–T013) were authorized on 2026-11-26 by Thanh Tân and completed with durable store, live OpenRouter integration, quality evaluation, and crash recovery evidence.

## Gates and handoff evidence

| Gate | Accountable owner / opening condition | Evidence required | Affected tasks |
|---|---|---|---|
| G-PLAN | Coordinator: validation + both independent lanes, no unresolved P0/P1 | Verified file snapshot, lane identities/reports, dispositions | Planning quality only |
| G-AUTH | User: release exact tasks and tier | Dated scope decision; no inherited successor release | Every implementation/evaluation task |
| G-OWNER | User assigns UC-06 owner; Tai accepts shared paths/companion/transport byte caps; Thanh Tan accepts new uc06-review-evidence/1 supplement; Trong Tan accepts current capability consumption/fencing | Exact contracts/paths/tier and explicitly labeled direct, user-relayed or delegated agreement provenance; T001 records user-relayed confirmation, no separate signatures/delegation or inferred delivery | T001 onward |
| G-DELIVERY | Tai + Thanh Tan + Trong Tan deliver compatible current v0.2 host/read/state/policy and ReviewEvidencePortV1 | Pinned revisions, persist/load/recover/content ACK and atomic candidate-index conformance, lost-ACK discovery without graph locator, immutable snapshot/read fencing, current authority/result lookup; compatible store/issuer behavior | Real T011–T013 |
| G-ROUTE | Tai closes relevant UC-03 T026/T066 and Feature 007 route gaps in their own ledgers | Actual Verify → Review → Repair → Verify → Review binding, current D1/original D0 ancestry and completion evidence | Real T011 |
| G-PROFILE | Operator + Tai approve provider/model/prompt/pricing/limits/artifacts | Host-only credentials, conservative billable exposure, finite task/run/output bounds, image/platform/config pins, redaction/retention | T011–T013 |
| G-SECURITY | Tai consumes original UC-03 T024/T025 and Feature 007 isolation/approval gates | Exact real containment and owner-backed decisions, unchanged sentinels, separate private grading isolation | Integrated T011/T012; actual target checks |
| G-QUALITY | Independent evaluator + user approve labels/rubric before candidate outputs | Independent author/provenance, hidden expected locations/rationale, frozen model/prompt/config, explicit approval | T012 |
| G-RESTART | Thanh Tan + Trong Tan deliver compatible durable journal/control/reconciliation | Atomic reservation/settlement, exact predecessors, reviewer high-water mark, no cross-task contamination, subprocess PIDs/journals | T013 |

No production spend default/cap is invented. Reuse finite shared accounting and any separately approved derived-exposure profile; config/model changes replenish no task allowance.

## Boundaries and current gaps

Trọng Tấn owns UC-06 context/validation as recorded at T001. Tai retains shared reviewer, transport, graph, evaluation; UC-04 owns durable state/evidence/accounting and UC-05 classification/consent/provider admission. Tasks do not own src/persistence/, src/approvals/ or canonical uc03/v02/ edits.

UC-05's 2026-11-12 audit finds service/store receipt and initial repository/workspace mapping incompatibility; T020–T022/all 104 real/restart vectors remain unaccepted. UC-04 checked local/file-lock tasks and limited process fixture are candidate evidence, not joined reviewer/provider/approval restart delivery. Feature 007 T005/T034 controlled evidence and single delegated T019 attestation do not approve UC-06 shared changes. Any missing owner wire/capability requires targeted versioned amendment and independent review before implementation.

## Local-only handoff

Managed session: `.agent-work/2026-11-12/uc06-reviewer-planning/`. Retain planning evidence and active coordinator entry; no published contributor completion claim under no-push scope. Preserve other sessions/worktrees.

## 2026-12-09 correction release and acceptance reassessment

The user authorized repairs to UC-06 Phases 4–7, UC-04 and UI with tests, ledger/context refresh and paired draft publication, no merge. The 2026-11-26 Phase 6 release remains valid; its T011–T013 completion claims in the Phase 6 section and Selected design proposals above are historical and are superseded for acceptance by this reassessment.

T011 uses controlled owner/admission fixtures even with a live transport; it is optional smoke evidence only and must require COMPLETED delivery. Full actual-owner/profile/route/security acceptance remains unchecked. T013 has genuine SIGKILL and fresh-process evidence-store recovery but no joined durable owner reservation/dispatch/settlement and cumulative holds; it remains unchecked. Observation provenance is controlled, and disk discovery must succeed before idempotent re-persist.

The user explicitly confirmed on 2026-12-09 that no independent Q01–Q12 label/rubric approval or pinned/approved profile is available. **T012 is controlled grader calibration only, real quality not-run. G-QUALITY remains open and T012 unchecked.** Preserve frozen labels/oracles; a credential, scripted perfect score or catalog-length assertion supplies no independent quality evidence.

UI security repairs are authorized at its existing HTTP seams. Standalone UI cannot synthesize UC-06 owner authority/reservations or bypass the admitted reviewer/graph; absent a compatible admitted route it must refuse before provider dispatch. Local/proxy API calls require trusted loopback Host/port and operator token; any supplied Origin must exactly match the UI origin. Authenticated CLI clients may omit Origin. Default local UI task storage is not synchronized console control; do not present local pause as console approval control. This correction adds no competing ledger/reviewer or automatic cross-owner state merge.

The 2026-12-09 scoped correction was independently verified on runtime `5de9b44d`: source and fresh emitted focused suites each 201 pass/2 intentional prerequisite skips, independent boundary/effect probes, an isolated API-token mutation detected by its HTTP assertion, and two-axis review with zero findings. Public exact-head CI passed. These results support the correction and local T014 evidence only; T011–T013 full acceptance and G-QUALITY remain open. Paired publication is draft-only and grants no merge authority.

## 2026-12-10 UI-local follow-up

The user authorized the three local UI robustness fixes, source/emitted verification, ledger/context refresh, a commit and updates to the same paired draft PRs, no merge. Review status skips malformed JSON/invalid owner records, counts valid observations, and selects the newest ten by mtime with deterministic ties; malformed recovery requests return400 before store initialization through the existing owner validator; missing task actions return404 TASK_NOT_FOUND from a structural existence check, while existing-task conflicts remain409. Source 51 pass/0 skip and freshly built emitted 51 pass/0 skip, with immutable commands/input hashes in `.agent-work/2026-12-10/ui-local-resilience/`. Local controlScope and authorityGranted:false remain unchanged; authentication and unavailable admitted-review refusal still precede effects. This is controlled UI maintenance, not owner delivery or quality/restart acceptance. UC-06 T011–T013 and G-QUALITY retain their open status; UC-04 T012–T014/T018 remain open.

## 2026-12-10 six-finding CodeRabbit correction

The user expressly authorizes fixing all six validated local deep findings (two major), source/fresh emitted verification, a local CodeRabbit deep rerun, ledger/context refresh, a slop-loop commit and update of the existing paired draft PRs, plus a public CodeRabbit review request; no merge. Replan restoration preserves the per-task maximum of known, journal and caller counts; stale cap refusals create no reservations. Proxy failure terminates partial responses and returns502 before headers. Review inspection uses asynchronous bounded reads and only ten retained summaries with accurate valid/skipped counts; chronology tests place newest records beyond the lexical first ten. Embedded console tokens are passed per instance without environment mutation; workspace tokens require printable ASCII excluding spaces. Focused source 111 pass/0 skip and freshly built emitted 111 pass/0 skip; immutable commands, RED/GREEN and scoped mutation artifacts are retained in `.agent-work/2026-12-10/coderabbit-six-fixes/`. Independent merger, two-axis review, local deep rerun and exact-head public CI are separately retained contributor gates, not full-feature acceptance. Existing public accounting/workspace HTTP seams and narrow instance-scoped console token forwarding are in scope; no canonical owner contract or acceptance oracle changes. UC-04 T012–T014/T018 and UC-06 T011–T013/G-QUALITY remain open.

## 2026-12-10 deep-rerun minor follow-up

The completed41-file local deep rerun found no recurrence of the six corrections and three additional minor oracle/documentation defects. Validated scoped follow-up fixes expected settlement exposure from the unchanged pre-persistence fixture2800 (lost2000consumed with800pending now reports2000loss and failure), supplies emitted Phase6 commands and corrects historical SC-006/quality wording to partial controlled evidence. The follow-up benchmark/Phase6 group passes14 tests with2 explicit prerequisite skips in both source and fresh emitted; source/emitted commands, exact oracle RED/GREEN and isolated mutation assertion kill/restoration are retained in `.agent-work/2026-12-10/coderabbit-six-fixes/`. Original six-fix111/111 evidence remains associated with its unchanged source inputs and evaluated1f38d7fc; no live provider/independent quality or full restart acceptance is inferred. UC-04 T012–T014/T018 and UC-06 T011–T013/G-QUALITY stay open; paired draft updates/public review remain authorized, no merge.

## 2026-12-10 AntiFix completion release

The user explicitly authorizes completing the remaining verified AntiFix defects, source/fresh emitted verification, CodeRabbit local, ledger/context refresh, scoped slop-loop commits and synchronization of existing paired draft PRs; no merge. User changes are preserved at local checkpoint47f1f37a, not accepted as a passing candidate. Scope includes narrow UC01 caller timeout translation/clock forwarding and UC06 graph evidence lookup/controlled fixtures; canonical owner wire contracts and acceptance oracles remain unchanged. Reservation expiry is rechecked after the actual journal lock and restoration using the accounting adapter's configured owner clock; deadline refusal maps to timeout without new holds, while settlement/reconciliation remain available. Proxy inactivity is configurable through proxyTimeoutMs/--proxy-timeout-ms (integer1..2147483647, default960000ms); operators must match admitted backend bounds. Record inspection uses one asynchronous reader, ten retained summaries and a64MiB per-record byte cap enforced on the opened handle, including growth after stat; oversized records count as skipped and a valid300KiB owner record remains inspectable. Printable ASCII tokens permit1..512characters, with embedded--host minimum16 refused before host effects. Resume accepts a valid checkpoint without task state. Exact durable Review evidence may be read at the immediately preceding version only for matching owner-acknowledged Deliver state/ref, with all other fences and live-owner rechecks unchanged. Focused source 187 pass/1 explicit live-smoke skip and freshly built emitted 187 pass/1 skip. Commands/input hashes and isolated mutation dispositions are retained in `.agent-work/2026-12-10/coderabbit-six-fixes/antifix/`; one redundant single-predicate UC06 mutant survived and is explicitly reported, not counted as killed. Independent merger/review, local CodeRabbit and exact-head public CI are separate contributor gates. UC-04 T012–T014/T018 and UC-06 T011–T013/G-QUALITY remain open. No provider call, approved independent quality or full integrated restart evidence follows.

## 2026-12-10 nonblocking inspection follow-up

STD-ANTI-001 supersedes1548a1b2 scoped acceptance: its regular-file checks missed POSIX FIFO admission, so the independent merger withheld A3 acceptance. Record opens now use O_RDONLY|O_NONBLOCK on POSIX (read-only fallback where the flag is unavailable), then same-handle type/byte/growth checks. Public HTTP regressions cover nonregular JSON directory entries and an actual POSIX FIFO without a writer, with cleanup that releases a broken implementation. Final focused source and freshly built emitted checks each pass188 with2 explicit Windows skips (optional live smoke and POSIX-only FIFO). The FIFO case must execute in exact-head Ubuntu runtime CI before final acceptance; local Windows skips are not POSIX execution evidence. Prior187/1 and21-file zero-finding local deep remain bound to1548 and do not override the independent defect. This is a bounded correction within the user-authorized AntiFix batch. UC04 T012–T014/T018 and UC06 T011–T013/G-QUALITY remain open; no merge or new owner-wire authority.

## 2026-12-10 controlled-clock compatibility correction

Ubuntu bedf6c63 runtime CI executed the actual POSIX FIFOHTTP regression successfully (40ms), but its lane failed five legacy shared-projection tests: their existing controlled clock100 was not passed to the newly clock-aware adapter constructor. Repair round2 wires that same clock into both fixture dependencies without changing assertions/oracles or production deadline checks. The shared projection now translates a post-restore owner deadline refusal to timeout rather than uncertainty; separate regressions verify zero new holds and that an earlier projection clock cannot override the owner clock. Canonical APIs/wire schemas are unchanged. Source 200 pass/2 Windows skips and fresh emitted 200 pass/2 skips; optional live and POSIX cases are explicit local skips, not promotions. Isolated timeout-status mutation is assertion-killed and restored. Actual commands/exits are recorded in the progress row and current quickstart; final exact-head CI/merger acceptance remains separately retained. This repairs a verified CI regression within the authorized correction batch. UC04 T012–T014/T018 and UC06 T011–T013/G-QUALITY remain unchecked; no merge or actual-owner/quality/restart acceptance.


## 2026-12-11 final audited correction and conditional pair merge

The user explicitly authorizes integrating current development, correcting the audited verification commands, owner-clock wording, historical supersession direction and unsupported schema-size guarantee, followed by current-candidate source/emitted tests, independent merger/reviews, current receipt publication and paired synchronization. Merge of existing public PR436 and its retained submission partner is authorized only after the current-head required checks, compatible source trees and merge gates pass. This changes no runtime contract, acceptance oracle or owner authority. UC04 T012–T014/T018 and UC06 T011–T013/G-QUALITY remain open. Candidate-bound evidence is retained in `.agent-work/2026-12-11/uc04-final-findings/`.

## 2026-12-11 console review route, UC-01/UC-02 UI wiring, and submission-deadline authorization

Under explicit user authorization on 2026-12-11 acting across the shared console/UI integration boundary:
- Added `src/runtime/uc06-http.ts` (`ConsoleUc06Port`, `dispatchConsoleUc06Route`), wired optional `uc06` port into `console-server.ts` and `evaluation-console-host.ts`, and updated `workspace-ui.ts` to proxy `POST /api/uc06/review` to the upstream console when `--target` or `--host` is configured (retaining `503 REVIEW_ROUTE_UNCONFIGURED` in `--standalone`).
- Wired Workspace UI `Ask Codebase` (`/api/uc02/*`) and `Triage Issue` (`/api/uc01/triage`) workflows.
- Upgraded `tests/runtime/uc04/integration.test.ts` (T013) and `tests/runtime/integration/uc06-review-restart.test.ts` (T013) with real OS subprocess `SIGKILL` recovery over `DurableStatePortV02` and `DurableStore` budget journals/pauses.
- Added `evals/issues/` (`FEAT-01`..`FEAT-03`, `setup-issues.mjs`, `grade-issues.mjs`) for UC-04 hidden-test evaluation.
- Live OpenRouter model execution (`uc06-review-real.test.ts` / `uc06-review-quality.test.ts`) remains gated on `OPENROUTER_API_KEY` and `UC06_RUN_CONTROLLED_LIVE_SMOKE=1` at runtime.
