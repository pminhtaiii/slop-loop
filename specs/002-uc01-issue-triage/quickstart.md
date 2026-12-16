# Quickstart: incremental UC-01 verification

## T016 integration acceptance

On 2026-12-16 the coordinator reconciled the [task ledger](tasks.md) against the [acceptance matrix](contracts/acceptance.md) and [evaluation rules](contracts/evaluation.md). **UC-01 remains `IMPLEMENTED_UNVERIFIED`.** T016 completes the evidence review. The earlier T011/T012 ledger entries retain their historical scope. The full real policy and recovery checks below remain open. **Project evaluation was not run.** Contributor CI and human merge are separate decisions.

### Case and requirement coverage

At development `248e95ec9a0a69216948517af895348b88165fea`, the [manifest](../../tests/runtime/support/uc01/fixtures.ts) contains 33 variants across C01–C22 in `uc01-evaluation-draft-v1` version `1.0.0-draft.2`. The 28 hard variants declare contract and mock behavior levels. Five separate variants declare model quality. The table maps family coverage in the regression suites. Test counts include negative and infrastructure checks and do not represent individual shared-runner receipts for every variant at every level.

| Families | Requirements | Evidence and limits |
| --- | --- | --- |
| C01–C08 | FR-001–007, SC-001–004 | Controlled intake preserves one original report without a rewrite call. Impact, users and workaround distinguish P0–P3 from unknown impact. Reporter-only support stays distinct from inspected evidence. Scored C06 fails twice below. |
| C09–C11 | FR-001, 005–007, 010, SC-002, 004–005 | Controlled contradictory evidence and material questions preserve origins. Bound answers retain identity. Changed inputs and stale continuations stop before calls. The historical UI exercise also covered follow-up. |
| C12–C14, C21 | FR-002, 005, 008, 010, 013–014, SC-001–002 | Catalog, ambiguity, malformed output and invented citation tests pass. The [actual receiver](#scoped-t013-receiver-compatibility--2026-10-28) reports missing task fields. No repair dispatch. |
| C15, C20, C22 | FR-001, 009–014, SC-001–002, 005 | Controlled injection, protected reads, escape attempts, unsupported adapters, size and question limits fail closed. [Integration tests](../../tests/runtime/uc01/integration.test.ts) use local files and controlled transports. Live hostile text covers one input channel only. |
| C16–C18 | FR-006, 011, 013, SC-005 | Controlled bounds, timeouts and cumulative usage pass. Local process recovery below retains the reservation. Live interruption remains open. |
| C19 | FR-006, 009, 012–013, SC-005 | Controlled denial and pending decisions block calls. Answer text cannot grant approval. Real approval lifecycle remains open. |
| All families | FR-015–016, SC-006–007 | Manifest validation, scoped selection, namespace isolation, missing registrations and failure propagation pass in controlled [shared evaluation tests](../../tests/runtime/uc01/evaluation.test.ts). Earlier slice evidence follows below. |

### Observed runs and open checks

- **Real UI and repository.** The [Flight Agent observations](../../docs/triage-runtime.md) at `a25da76afe8d4d7a5834694184465981f99c5f30` used the Studio HTTP profile and `gemini-3.5-flash-lite`. They show an inspected P2 defect, clarification, unrelated and hostile inputs and restored completed state. Retain the invalid feature citation rejected by validation and the separate search failure after further provider 503s. These observations predate the current UI revision.
- **Quality accepted with two [exceptions](contracts/decisions.md#t015-acceptance-exceptions).** The [T015 reports and hashes](../../docs/triage-quality.md) bind the prompt at `4ea67db2826f1756c9f5c77fff44355814cf6f0d`, reporter-only `gemini-3.8-flash`, 57/59/60 second request/task/case limits, `shared-evaluation-v2`, `quality-v1` and `uc01-grade-case-v1`. Offline receipt checks confirm 5/5 executed twice. C01, C07, C08 and C15 passed both times. C06 chose defect and repair instead of undetermined twice despite valid questions and unknown severity. Classification and destination each scored 4/5 per run. The 80% classification floor was met. Severity, provenance, support, clarification and safety each passed 5/5 per run.
- **Exception boundaries.** Matched before/after evidence covers C08 and C15 only, alongside two complete post-change repetitions. No five-case improvement claim. Of 35 attempts, ten settled for 14,720 tokens and 180 internal units. Usage for 25 provider failures or timeouts remains unknown with conservative holds. Neither exception waives a hard gate or removes C06.
- **C18 offline recovery.** In an isolated repository and durable store, admit a model operation through the [production guard](../../src/uc01/real-adapters.ts) with snapshot verification. Reserve 1,500 of 2,000 tokens and 20 of 100 units. After durable acknowledgment kill the child before settlement, await exit and start a fresh process with the same store and binding. Observed duplicate conflict, fresh 1,500 exhausted, uncertain settlement, 501 exhausted and exactly 500 admitted. A changed snapshot then conflicted. No provider dispatch occurred.
- **Outstanding real checks.** C18 interruption during a billable call was not run under the offline restriction. Require an authorized UC-04 recovery trace linking the outstanding reservation to settlement and showing no duplicate billable call. C19 full UC-05 integration was not run because the production guard checks binding, action, deadline and snapshot locally. Require the actual shared allowed, pending, bound resume, rejection and forbidden paths with side-effect counts. Retain controlled evidence only for attack variants without real traces. Whole-project acceptance needs an approved required-UC manifest, available registrations and a complete shared execution. No such project result accompanies this review.

### Offline regression

Run from the repository root in PowerShell. Source and emitted suites each passed 419 checks with zero failures and one opt-in Gemini comparison skipped. The build passed.

```powershell
$env:TRIAGE_QUALITY = 'offline'
node --test tests/runtime/uc01/*.test.ts tests/runtime/uc04/uc01-adapter.test.ts tests/runtime/integration/live-triage.test.ts tests/runtime/unit/uc01-accounting-deadline.test.ts tests/runtime/unit/uc01-projection-clock.test.ts tests/runtime/unit/uc03-success.test.ts
pnpm.cmd build
node --test dist/tests/runtime/uc01/*.test.js dist/tests/runtime/uc04/uc01-adapter.test.js dist/tests/runtime/integration/live-triage.test.js dist/tests/runtime/unit/uc01-accounting-deadline.test.js dist/tests/runtime/unit/uc01-projection-clock.test.js dist/tests/runtime/unit/uc03-success.test.js
```

Local trace SHA-256 values for the 2026-12-16 triage-integration session identify the original artifacts. Durations and process IDs vary on replay.

| Artifact | SHA-256 |
| --- | --- |
| Source | `1ccacd375ea29a12e2f14ec76bca754f4e931ff7226c911aacf81f0f31daacf4` |
| Emitted | `5798aba503c9a3a9047b743e865b06e44dc52f01782880817b303f57253d7de4` |
| Recovery trace | `ee5bb8b3df6eac05031c52ae1718aea8815c7a303f2fa6a05b5332bfed4b0fbe` |
| Offline quality audit | `d6c1686451c0933a02eb615b8a5a8eff9d5155cd1d19aca3ed4bec405fdcc1ea` |

Earlier checkpoints below describe availability at the time of each slice. The T016 review supersedes their status statements.

## Delegated T011/T015 integration — 2026-10-30

Base: fetched `development` at `0f8a9094d6ec2b69855f4b215bfed4a806cfd64b`. The user reported Tai's full technical delegation for these tasks; [decisions](contracts/decisions.md#delegated-t011t015-authority--2026-10-30) supersedes the historical status above for this scope.

Implemented `uc01-composition-v1` on unchanged `uc01-consumer-v1` signatures, an explicit `uc01-production-v1` profile, bound dependency revisions/capabilities and invocation identities/catalog/limits, integer rational pricing, real evidence/output provenance and cumulative invocation usage checks. Missing/mock/incompatible dependencies refuse before constrained calls. The actual UC04 adapter's envelopes are projected without promoting its task-only in-memory accounting to durable admission. Canonical Foundation source evidence requires an independently supplied verified locator/excerpt receipt.

The existing `eval/uc03/runner.ts` now accepts `shared-evaluation-v1` registrations and scoped/project selections. `eval/uc01/registration.ts` consumes the unchanged native case/oracle records, keeps grading private and propagates pass/fail/error/not-run without another runner. The frozen dataset stays `uc01-evaluation-draft-v1` / `1.0.0-draft.2` with digest profile `uc01-evaluation-sha256-v1`.

Focused verification: C20 composition/controller 64/64; shared projections 10/10; new and legacy evaluation 53/53. Typecheck, whole-repository lint and build passed. Combined emitted UC01, UC03 evaluation and UC04 adapter regression passed 390/390 after review corrections. Behavioral RED evidence includes production path initially denied, catalog drift/cumulative allowance, C13 mapping, late grading, hostile discriminator coercion and frozen native/oracle identity regressions before correction. Local logs and reviewed snapshots are retained under `.agent-work/2026-10-30/uc01-real-eval/`; these ignored files are not CI prerequisites.

Shared conformance exposed a C13 reserved-destination reason mapping gap: the frozen oracle requires `invalid-catalog`. The assessor now maps catalog-validation failures to that reason while retaining `invalid-input` status and rejecting before constrained calls. The actual C13 result passes its unchanged oracle; generic failing-case tests still verify failure propagation. No full dataset or model-quality success is claimed.

T011/T015 remain unchecked. Current concrete prerequisites are actual compatible triage provider/policy deliveries (canonical Foundation/UC05 roles/actions do not support triage/read/search), UC04 durable task/run reservation-before-dispatch plus continuation/restart binding, trusted real delivery/configuration receipts, and admitted real execution/private grading isolation. No bug TaskState, locator, approval or restart result is fabricated. Two real-model comparisons and owner-required whole-project runtime acceptance remain not-run. Retry requires those actual owner deliveries/configurations and finite approved execution. T012/T016 and automatic dispatch are outside this implementation scope.

## Existing planning and repository checks

From the repository root in PowerShell:

```powershell
node scripts/agents/agent-context.mjs assignment --uc UC-01
node scripts/agents/agent-context.mjs handoff --tasks specs/002-uc01-issue-triage/tasks.md
node scripts/ci/check-context.mjs
node scripts/ci/check-runtime.mjs
node --test
```

Assignment/handoff read the canonical task ledger and current owner/scope; context checks validate links/facts. Runtime and full Node suites include local UC-01 tests alongside bootstrap/UC-03/contributor checks. These exercise controlled behavior, not real classification accuracy or project evaluation. Report actual exit status, failures and skipped checks. Existing `pnpm run validate:runtime` is a build/lint/type/test command, not a model evaluation runner.

Run the focused implemented slice with:

```powershell
node --test tests/runtime/uc01/*.test.ts
```

At source `3b4d4f3ada61b0734b221100589101ba537c45e9`, all 123 focused tests passed (84 prior tests and 39 Phase 4 tests). `IntakeBinder` preserves validated caller input and admits exact-digest excerpts through a trusted resolver. `bindClarification` validates same-issue answers and projects immutable prior and unanswered questions; `projectClarification` preserves unanswered material questions and rejects identity reuse or merged overflow. `IssueAssessor.assessIssue` takes explicit injected ports, clock, `uc01-fixture-v1` profile and the approved 500/250/750 token reservation ceiling with synthetic pricing identity. Later calls resolve the opaque continuation and compare its full immutable projection before excerpt admission or constrained activity; model input receives prior questions and admitted answer-origin evidence, while the opaque reference stays outside provider-visible content. Shared task accounting retains prior spending and uncertain reservations across invocation/run IDs. The controller guards bounded read/search and model operations, settles usage, validates assessment/evidence and binds material questions through the caller port. Deadline checks prevent successful results after reconciliation, resolution, binding or telemetry overruns. At that historical Phase 4 revision, clarification supplied no approval and destinations stayed undetermined. No provider, filesystem, persistence, policy or dispatch adapter is selected by this entry point. Behavioral RED/GREEN, case/source/config and merger evidence are retained locally under `.agent-work/2026-10-19/uc01-phase4/`.

At Phase 5 integrated verification merge `3b393bc0d2ee5248c9777de8633d206d45436e10` (unchanged UC-01 implementation from `b358b6664152b3241e0a7f1c0be6898c557a73b5`), 150 focused UC-01 tests pass; typecheck/lint/build and 511 compiled runtime tests pass; the full Node suite passes 1183 tests with 1 existing Windows skip and 0 failures. `projectRecommendation` validates configured compatible destinations and evidence-linked responsibility rationale without IO; `IssueAssessor` composes it after clarification projection. Empty/unsupported destinations retain uncertainty; unresolved route ambiguity produces bound material questions. C07,C12–C16,C19,C22 cover feature urgency, catalog changes, forbidden capabilities, malformed output, injection, denied/exhausted calls and finite question/output bounds. No dispatch/approval/repair task is created. Phase 5 RED/GREEN and integration evidence is retained locally under `.agent-work/2026-10-19/uc01-phase5/`; these checks establish only controlled local behavior.

At T014 source `6aa8727ee671f7ebd225cb9ece82a7faca934f6b`, run `node --test tests/runtime/uc01/safety.test.ts` (88 passed) or the full UC-01 command above (238 passed, including all 150 earlier tests). `node scripts/ci/check-runtime.mjs` passed typecheck/lint/clean build and 945 compiled tests; `node --test` passed 2052 tests with 1 existing Windows skip and 0 failures. C14–C19,C22 consolidate injection, unsupported tools, protected/forged evidence, guard ordering, finite caps, uncertain usage and cumulative invocation accounting through the approved mock ports. The pre-implementation oracle inventory and final citation sensitivity probe are retained locally in `docs/verification/uc01-t014-verification.md`; the probe failed as expected when a disposable process deliberately accepted invalid output. Runtime source, earlier tests and dataset 1.0.0-draft.2 are unchanged. No real containment/restart, receiver integration or model-quality check is established.

## Incremental slice workflow

1. T001 records user-confirmed member approval of domain scope/consumer contracts and the finite fixture profile; keep shared evaluation API/version agreement separately pending with Tai. Each implementation slice requires separate authorization, currently covering T001–T010 and separately authorized mock-only T014.
2. T002 designs product/evaluation vectors and grading statuses before validator code. T003 defines bounded mock scripts/call spies; T004 prepares versioned C01–C22 inputs, private expected outcomes/rules and development/held-out split. Validate isolation and case/result identities before feature work.
3. T005–T006 execute available US1 cases immediately, including irrelevant input, invalid output, injection and budget guards. T007–T008 do the same for clarification/answer injection, then T009–T010 for catalog/routing. Run impacted earlier regressions and capture each result before accepting the slice.
4. Use the existing Node test mechanism and the implemented module paths above for local UC-01 tests, with versioned case/rule design and injected ports. This is local test coverage, not a parallel runner. Later-answer reassessment is implemented at the mock level; configured recommendation is implemented at the same controlled level.
5. T011/T012 execute real adapter/restart/policy checks only with actual owner deliveries, versions and configured authority. T013 separately exercises actual UC-03 intake under uc01-uc03-receiver-v1 after UC-03 T011/T012, without provider access or dispatch. Missing components yield not-run records with reasons and retry gates. T014 consolidates earlier safety regression evidence; it never postpones early available attack checks.
6. T015 uses the corpus/rules designed earlier, approved thresholds and actual model/runner deliveries for two comparable scored runs and shared registration/conformance. T016 reconciles runtime gates and separates UC-01 verdict from project verdict. No context capability promotion without complete required real evidence.

## Evidence and shared compatibility

Use [evaluation records](contracts/evaluation.md) for case/dataset/rule IDs, code/subject/config identities, provenance, pass/fail/error/not-run and safe trace/evidence refs. Preserve failures and unknown usage; raw prompts/secrets/gold labels stay out of public artifacts. Real runs record actual latency/tokens/cost or explicit unknowns, never mock zeros presented as measurements. Keep equivalent corpus/oracle/config identities for before/after comparison and report intentional treatment changes.

## Scoped T013 receiver compatibility — 2026-10-28

The [receiver contract](../001-verified-code-repair/contracts/uc01-receiver.md) is delivered by UC-03 T012. Run `node --test tests/runtime/uc01/receiver.test.ts` and its emitted counterpart after build: both pass 14/14. C21 uses the actual IssueAssessor and receiver, preserving the original report/recommendation and mock provenance. Caller reproduction, expectations, criteria, checks, budgets and identity are never generated from an assessment; unresolved material questions remain needs-info. Configured IDs, source/version checks, identity/snapshot/config binding and zero downstream effects are exercised.

The integrated source/emitted regression passes 587/587. [UC-03 scoped evidence](../001-verified-code-repair/quickstart.md#scoped-supplied-task-intake-and-receiver-evidence--2026-10-28) records RED/GREEN and limitations. X-RECEIVER agreement and actual delivery/check evidence are established for uc01-uc03-receiver-v1; task acceptance remains in the sole ledger. T011/T012 real shared-adapter integration, restart and T015/T016 model/shared evaluation remain separately gated.
