# Runtime integration implementation evidence

## Final sign-off with exceptions — 2026-12-12

UC-02, T041 and G-QUALITY are complete by [explicit user decision](../contracts/decisions.md). The [acceptance record](live-quality-acceptance.md) owns the derived hashes, original and corrected grades, controlled receipts, sample metrics, limitations and disclosure. The six SC-014 dimensions pass 42/42 and controlled exhaustion checks pass 3/3. Seven dimensions pass 36/42. Overall 23 pass and 19 fail. The user accepts AI assistance and residual limitations. Neither advisory score set changes grades.

The evaluator alone changed over `c0561106`. A synthetic regression first failed on the projected start line and then on the legacy provenance check. Both now pass, with negative coverage for absent, ambiguous, misbound or insufficient ranges. Standards and Spec review exposed two additional false negatives on `690e2475`. Regression now covers identical text at disjoint coordinates and a second ID citing the entire admitted span. Spec and Merger also caught ambiguous recovery on `55fea6f3` when one of two overlapping excerpts was hidden by another ID. Grading now refuses that expansion. All three derived exports match byte for byte. Final regression logs use the `-r3` suffix. Source and fresh TypeScript build tests across the 51 UC-02 files pass 688/688 each, zero skips. Commands use `node --test --test-concurrency=3` over `tests/runtime/**/question*.test.ts` and their emitted equivalents. Three independent reason checks exercise tool, model and scan limits. Local logs and digest checks are retained in `.agent-work/2026-12-12/uc02-final-release/`. Public exact-head CI and review receipts are reported with the paired Drafts. No re-execution of Live or Ragas.

## Historical official experiment checkpoint before correction — 2026-12-12

Implementation is feature-frozen. The supplied `g-quality-live-final-v1` experiment completed: 45 cases, 42 observed live/48 observations, three controlled-only limits, 48 bound AI-assisted/user-accepted adjudications (not independent human grading), and 70/70 applicable supplemental Ragas scores. **T041/G-QUALITY/full acceptance remain open**: six SC-014 deterministic dimensions pass on 40/42 live cases; the campaign summary additionally requires expectedOutcome and passes 34/42; overall grades are 21 pass/21 fail. Two regrade provenance failures are a reproduced evaluator subrange-projection defect; source/results are unchanged and repair needs separate approval. Completion of execution is not acceptance.

The [live-quality acceptance record](live-quality-acceptance.md) owns final input hashes, deterministic/semantic denominators, SC-006/007/014 mapping, G-LIVE evidence limits, Recall@5 history, Ragas, latency/usage, ten prior HTTP-503 recovery cases, and minimal proposed evaluator repair. Cold independent indexing per case without cross-case index reuse is an accepted experimental-method limitation. Historical records below retain their original candidates, authorizations, counts and not-run statements; they are not current claims that no live experiment ever occurred.

Frozen integration evidence: UC-02 687/687 source and fresh-emitted checks per layout; public CI on `8378ae7e` passed all seven jobs, with runtime 6,257 pass/22 skip/0 fail and contributors 696 pass/5 skip/0 fail. These are historical controlled/CI results, not autonomous answer-quality acceptance or current-head results. Seven newer development commits through `53a1fd9a` were merged without conflicts as `d7838192` before this documentation batch; all UC-02 source and locked configurations remain unchanged. This batch's consistency/review/Merger receipts stay local under `.agent-work/2026-12-12/uc02-final-acceptance-docs/`; current publication CI is observed separately.

Documentation-batch focused source verification: `node --test tests/runtime/unit/question-evidence.test.ts tests/runtime/unit/question-grade.test.ts tests/runtime/integration/question-live-campaign.test.ts` passes 42/42, zero skips/failures, using controlled transports. The first sandbox run retained 38 pass/4 failures from temporary-file rename and isolation access restrictions; the exact unsandboxed run passes and does not relabel that failure. Planning validation, managed context refresh, progress/context checks, scoped Prettier and whitespace checks pass. The unchanged projection's independent synthetic probe reproduces its missing second subrange; this diagnosis is not a repaired regression or a new acceptance pass.

## Historical publication boundary (2026-12-07)

The 2026-12-07 user release now permits paired Draft PR creation, followed by an explicit stop after both synchronized drafts exist. The user retains CI and CodeRabbit follow-up; publication uses `--skip-review-request`. Earlier permission statements below describe their historical checkpoints. Merge, live/provider quality and official acceptance remain gated, and this bounded publication handoff does not assert the later CI/app-linked contributor completion gate.

## Candidate and evidence scope

2026-12-06/07, branch `feat/rag-runtime-integration`, base `00b65447cbc2da2356b7a276a6060b67c93eac7a`. Seven non-overlapping development commits after the earlier `e01bb78a` base added UC-03 evidence and Workspace UI/proxy. Runtime verification used frozen uncommitted candidate `4c66471b643d8e54c06d5b2f6130ec5ee3c7c319998b1f374c5dfca8437c0aff`; corrected contributor-tooling verification used `c0e39acf6c4dbad8d1e5456633b244e2455e238a09b43b9285fdd457daf70482`. The sole code difference is the supported pnpm offline-install test invocation, with all assertions retained. The 189-file runtime snapshot remained unchanged. Later task/context/review records require their own candidate association; neither base HEAD nor an earlier pass proves those later documents current.

The user's 2026-12-07 instruction authorizes scoped commit/push after verification/review. PR creation, merge, live LLM calls and official acceptance remain separately gated. T027–T035 and T017 have passing applicable source/controlled evidence below. T018 and the independent two-axis review have passed for the bounded source/controlled scope; final integrated receipts and review association are recorded below.

Current receipts are under `.agent-work/2026-12-06/rag-runtime-integration-final/`. Each command receipt records arguments, exit status, elapsed time and log path. File snapshots and factory manifests bind the evaluated inputs; HEAD alone does not identify this uncommitted candidate.

Continuation receipts are under `.agent-work/2026-12-07/rag-runtime-integration-completion/`. Predecessor interruptions and pre-freeze probes remain preparation evidence. Final independent merger `/root/final_verification`, registered `rag-runtime-final-verifier/T017`, retained its source/emitted verdict and contributor addendum under `.agent-work/2026-12-07/rag-runtime-verification-final/`. The final 189/189 source check and factory handoff passed at the evaluated runtime candidate; the independently assessed contributor-only delta permits reuse of unchanged runtime receipts. Eleven scoped worker handoff bindings passed at the corrected candidate, retained in `rag-runtime-integration-completion/acceptance/coordinator-pins.json`. Mechanical factory checks establish declared binding/coverage; the merger's criterion table supplies behavioral judgment.

## Requirement mapping

| Criteria | Public checks | Current evidence and limits |
|---|---|---|
| FR-019; T027 | question-config, question-session, question-budget | Product defaults/alternatives and independent question/literal limits; fixture profiles unchanged. Included in source question regression. |
| FR-001/004/013/018; T028–T030 | question-source, question-provider, question-host, question-runtime, question-index | Actual guarded snapshot/index/graph composition with injected transport, embedding and reranker boundaries. No live provider/ONNX quality claim. |
| FR-020/021; SC-005/009; T031/T032 | question-store, question-recovery, question-accounting, question-merger | Durable UC-04 writes/locks/CAS/quotas; seven child-process crash stages; no replay; conservative holds; operation-bound host reconciliation. Independent probes cover clarification recovery, exact retries, cumulative usage, closed/config-change refusal and historical identity. |
| FR-022; SC-010; T033 | question-http and question-project-evaluation | All approved `/api/uc02` routes, authenticated reads/writes, allowed POST Origin/JSON, durable 202/idempotency/version checks, no polling redispatch. Frontend guide: [API](../../../docs/api/uc02.md). |
| FR-010/011/023; SC-003/004/011; T034/T035 | question-registration, question-shared-evaluation, question-project-evaluation; existing evaluation/comparison/grade/recall tests | Original 36-case runner/grader plus separate ten-case product integration inventory; source and emitted reports contain all 46 rows. Ten integration cases pass; all 36 behavior cases preserve semantic pending, and exactly limits-01/02/03 retain native multi-call usage not-run. No fail/error is hidden. All six explicit retrieval routes and comparison reuse their native scorers; synthetic route checks preserve failing/diagnostic native verdicts. |
| SC-001/002/008; T017 | Source/fresh emitted question and foundation regressions, quickstart scenarios, independent merger probes | Source regression: 1,166/1,166, no skips. Independent source probes: 9/9. Fresh emitted runtime: 281 files, 5,259 pass/0 fail/18 gated or platform skips of 5,277. Contributor regression: 579 pass/0 fail/5 platform skips of 584. Exact commands and candidate bindings are retained. |
| T018 | Managed context update and context consistency checks | Eight affected context documents applied through `scripts/agents/update-context.mjs`, followed by managed command/prose/size corrections and the final progress update. Independent semantic verification passed; context checks pass (149 Markdown files; three canonical facts). |

## Retained checks

All following checks exited 0 unless explicitly identified as a retained failed/preparation run. Paths are relative to the two 2026-12-07 sessions above.

| Check | Result | Receipt |
|---|---|---|
| Clean emitted build | Pinned TypeScript compiler succeeds after the verified workspace `dist` target is removed; no stale emission accepted | `rag-runtime-integration-completion/fresh-build.json` |
| Source registration/native routes | 8/8; original 36 through actual composed host, three cold index preparations and 33 reopens without corpus embedding; native route failures/diagnostics preserved | `T034/accepted-source.json`, `accepted-source-report.json`, `native-shared-report.json` |
| Source regression | 1,166/1,166 across UC-02/foundation/provider/UC-04 and existing shared UC registrations | `final-source-regression.json` and `.xml` |
| Independent source project | 3/3 tests, actual 46-case report including seven child-process crash boundaries and lifecycle controls | `rag-runtime-verification-final/source-project.json`, `source-project-report.json` |
| Independent boundary probes | 9/9; restored clarification, historical turn/binding, config/profile/pricing refusal, exact reconciliation and normalized proxy ingress | `source-probes.json` |
| Full fresh emitted runtime | 281 test files; 5,259 pass, 0 fail, 18 existing gated/platform skips; inventory matches source | `emitted-full.json`, `emitted-runtime-results.xml`; report `emitted-project-report.json` |
| Contributor regression | 60 files; 579 pass, 0 fail, 5 platform skips of 584, after the focused 7/7 correction | `final-contributors-fixed.json`, `contributor-focused-fixed.json`; independent `addendum-contributor.json` |
| Lint / format | Full candidate checks pass; final document checks are repeated after context refresh | `final-lint.json`, `final-format.json` |
| Focused fault detection | Existing emitted proxy test passes baseline, fails its intended assertion with an isolated mandatory-Origin guard fault, then passes restored baseline; original source/emitted bytes unchanged | `mutation/receipt.json`; one scoped manual mutation, no repository-wide score or new dependency |

The original contributor run is retained as failed: 576 pass/3 fail/5 skip. Two failures arose from the local runner leaking `TEST_RESULTS_FILE` into reporter fixtures; the corrected ignored runner passes a reporter destination through arguments without that inherited environment. The unchanged package-manager test used `pnpm install --dry-run`, unsupported by pinned pnpm 12.5.1. The corrected test performs a real offline install in its existing dependency-free temporary project and preserves every assertion and negative-manager case. No dependency manifest/lockfile or product behavior changed. Focused and complete reruns pass; the independent addendum checks the exact one-line delta and runtime receipt applicability.

Earlier preparation checks, retained without promoting them to final-candidate evidence:

- `source-questions.json` / `source-questions.txt`: 36 source test files, 491 passed, 0 failed, 0 skipped; controlled boundaries only. This run precedes final specialized evaluation worker handoff.
- `source-foundation.json` / `source-foundation.txt`: 35 existing source test files, 589 passed, 0 failed, 0 skipped. Existing provider and UC-04 behavior remains covered.
- `root-lint.txt`: scoped coordinator-owned TypeScript lint passed before final all-candidate checks.
- `merger-final/`: independent pre-freeze probes and criterion map. Five source probes passed; these are preparation evidence, not the final candidate verdict.

## Independent findings and corrections

| Finding | Reproduced failure | Correction and regression |
|---|---|---|
| M-FINAL-01 | Actual monotonic-clock checkpoint contained fractional reservation bounds; restored clarification continuation refused. | Round conservative checkpoint bounds upward within the existing limit. Validator unchanged. Deterministic fractional-clock regression and actual composed-host clarification restoration pass. |
| M-FINAL-02 | Polling an original clarification operation after follow-up returned the newer turn and examined revision. | Project operation-owned turn/result binding, retaining current cumulative task accounting. Independent follow-up/rebind probes pass. |
| Coordinator shutdown probe | Closing immediately after durable acceptance still dispatched the queued investigation. | Abort newly starting queued operations when service shutdown has begun. Regression confirms zero host investigation calls and retained cancellation result. |
| Coordinator index reader probe | Cold corpus indexing consumed the question evidence reader's returned-byte cap despite having a separate refresh ledger. | Separate guarded index reader counters over the same immutable lease; finite refresh scanned-byte output bound, unchanged graph output allowance and current revocation. Focused source regression passes. No retrieval algorithm/profile tuning. |
| Coordinator Workspace proxy probe | Existing upstream UI proxy rewrote Origin and injected a token before validating UC-02 requests; a POST missing Origin reached upstream (202). | Validate exact Host, original POST Origin, JSON media type and ambiguous headers on `/api/uc02` before proxy transformations. New proxy regression and existing UI suite pass 7/7 in controlled temporary state. |
| M-DEC07-01 | URL normalization allowed three equivalent UC-02 paths to skip the workspace ingress check before forwarding. | Normalize the routing path consistently with the backend before selecting UC-02 policy. Three independent source/emitted regressions pass with no durable session created on refusal. |

## Quickstart scenario coverage

The amended quickstart is exercised through public library/HTTP/shared entry points, not a live operator profile. Original late-definition, paraphrase/cross-file, ambiguity, no-execution, revision/citation and bounded-navigation scenarios map to `question-runtime`, `question-repository`, `question-evidence`, `question-session` and native evaluation suites. The composed host/provider/source/index suites add actual source-to-SQLite-to-graph-to-controlled-transport delivery. The HTTP/project suites cover all approved routes, same-task clarification/follow-up, rebind/switch, compact/cancel/close, auth/Origin/media admission, durable receipts and zero polling redispatch. `question-recovery` and the shared crash inventory terminate distinct child processes at accepted/reservation/dispatch/response/settlement/result/completed, then inspect identity, holds/charges and original receipts without replay. The independent merger verifies these expectations against returned results and persisted records separately.

Full source/emitted evidence remains controlled. Native evaluation intentionally reports multi-call directional usage as not-run for limits-01/02/03 despite each authoritative ledger settling 63 calls/6,300 tokens with zero reserved counters. Integration/reporting verification passes; full native semantic/usage acceptance is incomplete. No test expectation or grader was altered to turn that limitation into a pass.

## Gates intentionally not run

G-LIVE/G-QUALITY, real LLM calls, real-model semantic grading, answer-quality acceptance, live-provider cost/latency measurement and official acceptance remain unrun. Existing pinned retrieval measurements remain historical; this integration branch has not rerun the five actual ONNX datasets or changed locked retrieval settings, embedding/reranker models, inventories, gold spans or criteria. Controlled transport/embedding fixtures establish exercised integration behavior only. Scoped commit/push is authorized after verification/review; opening PRs and human merge remain separately unauthorized.

## Final integrated candidate

The final integration base is `5c16da5d5c4facc19e73e8a51d6b671d742493fa` (2026-12-07). Thirty-four development commits after the earlier `00b65447` verification base changed 41 paths; the checked fast-forward retained all 83 UC-02 file hashes with zero overlap. The reviewed correction candidate `a62043faaa7dc7cb38a684f9dce8b5c6a3d105eda2e47d767dec4abb3090744b` and integrated runtime candidate `f1e70c8b738b0d908982f30dac060919663d7111d09e9ca0ee6c4560ac0acc0c` have identical feature implementation bytes. Later task/status/evidence updates are metadata and receive their own final association. Earlier measurements above remain bound to their original candidates.

Fresh integration checks exited 0: pinned clean build; source/foundation **1166/1166**, no failures/skips; full freshly emitted runtime **5262 pass, 0 fail, 18 skipped of 5280**; contributor checks **634 pass, 0 fail, 5 platform skips of 639**. Exact arguments, elapsed times, logs and JUnit files are retained as `integrated-{build,source,emitted,contributors}.{json,txt,xml}` in the completion session. No dependency or lockfile was changed by this feature.

Independent merger `/root/final_verification` verified the correction with **62/62 source and 62/62 fresh emitted tests**, including original 36 behavior and ten integration cases, plus ten independent authority-refusal vectors per layout. Its immutable `correction-1/verdict.json` and factory evidence resolve the admission/context findings. Continuing merger `/root/final_binding` independently verifies the new base association, copies the public source/emitted authority probes to new paths, checks complete integrated receipts and validates the final metadata. Artifacts remain under `rag-runtime-verification-final/integrated/`; no earlier result is relabeled as a new run.

### Standards

ST001 (P2) found stale turn or missing/wrong pending-clarification authority accepted before durable refusal. The correction checks saved task/turn/clarification after idempotency lookup and shape validation, before session opening, version advancement, receipt persistence or dispatch. Actual HTTP/UC-04 regressions compare the entire stored envelope, cover turns/rebind and reconstruction, and prove a refused key remains unused. The intended RED returned 202 instead of 409; corrected checks pass. Independent Standards correction review resolves ST001 with zero open findings; original and corrected reports/bindings remain in `reviews/` and `reviews/correction-1/`.

### Spec

SPEC-001 (P2), independently reported for the same admission boundary against SC-010 and the durable-session/HTTP contracts, is resolved by that correction. Independent Spec correction review reports zero open findings. The shared native graders, inventories, fixture profiles, locked Mục 5 and all Q1–Q14 decisions remain unchanged. Convergence assessed 23 functional requirements, 11 success criteria, 16 acceptance scenarios and eight current integration plan steps; no new actionable source/controlled task was appended. Real-model/human acceptance remains externally gated.

### Context and handoff boundary

CTX-001 corrected the general OPEN sentence to include approved UC-02 numeric exceptions. DOC-SIZE-001 shortened three UC-02 context paragraphs while preserving canonical references and evidence tiers; each is below 20,000 normalized bytes. Managed update plans/receipts, final checks and independent semantic verification complete T018. T027–T035/T017/T018 completion records bounded technical evidence; it does not complete the contributor PR gate. Scoped commit/push is authorized; paired Draft PR creation, remote CI acceptance, merge, G-LIVE/G-QUALITY and official acceptance remain separate.

## Phase 10 (T036–T040) G-LIVE / G-QUALITY implementation (source/controlled tier)

2026-12-09, branch `feat/rag-live-quality-acceptance` over `2661945`. Implements `T036`–`T040` at controlled/source tier with zero real Gemini API calls; `T041` (`--smoke` live verification, 84-run `G-QUALITY` campaign, human HTML adjudication + `regrade`) remains open (`[ ]`) and gated on explicit user approval. Locked Mục 5 retrieval defaults, `QUESTION_FIXTURE_PROFILES`, 36 behavior cases/rubrics, `src/runtime/question-provider.ts`, `eval/questions/shared.ts`, `package.json`, `pnpm-lock.yaml`, and Web UI files remain unchanged.

- **T036** (`src/runtime/question-workspace-snapshot.ts`, `question-workspace-snapshot.test.ts`): read-only two-pass `lstat`/`realpath`/`sha256` snapshot owner supporting uncommitted add/edit/delete without git commit or OS locks, O(1) `checkBindingBounded`, deterministic `snapshotId`, exclusion rules, and fail-closed pass-2 drift/cancellation propagation.
- **T037** (`src/questions/{budget,budget-ledger,budget-ledger-reservations,model-types,model-compiler,model,graph-types,graph,graph-telemetry}.ts`, `src/runtime/{question-host-provider,question-host,question-rate-limiter,question-provider-gemini}.ts`): Gemini Native REST provider (`gemini-3.5-flash-lite` default, `countRequestExact` once before `reserveModelCall`/`generateContent`, Pacific-Time durable RPD/RPM/TPM pacer, zero retries, separate pacing vs fetch deadlines).
- **T038** (`eval/questions/{types,validation,validation-live,held-out-loader,runner-types,runner-admission,runner,grade-types,grade-admission,grade,compare-types,compare,compare-usage}.ts`): `tier: 'live'` (`live-large`, 2/3 reps, cumulative `turnUsage` + `rateLimitWaitMs`, `limits-01..03` kept in 36-case denominator as `not-run` `budget-exhaustion-controlled-only`, off-repo `>= 9` held-out isolation, `model-assisted` judge rejected on live tier).
- **T039** (`eval/questions/{live-campaign-state,live-campaign-regrade,live-campaign,live-fixture-tree,report-html-assets,report-html}.ts`, `src/cli/{question-cli-shared,question-eval}.ts`): resumable multi-day checkpoints with strict runtime validation, per-turn multi-turn `adjudicationTargets` & summed `turnUsage`, fixture tree cache matching `QUESTION_FIXTURE_REPOSITORY_DIGESTS` for workspace-less `--smoke`/`--full` runs, XSS-safe interactive HTML report with per-turn adjudication export, `--out` containment guard on `check`/`run`/`regrade`, and real binding `audit`.
- **T040** (`src/cli/question-ask.ts`, `question-ask-cli.test.ts`): single-turn and interactive REPL CLI with clarification continuation and explicit `/rebind`.

### Reviews, Merger Verification, and Observed Checks

- **Independent Two-Axis Review** (against baseline `2661945`):
  - Standards Reviewer (`2737de2b-a9c8-4f2f-8313-5195f3dc4bce`): 0 P0; resolved all P1/P2 items (unvalidated JSON casts in checkpoint/regrade, missing `--out` guard on `regrade`, snapshot cancel/deadline masking, O(N²) pass-2 lookup, `existsSync` before `realpath`, shared CLI helpers).
  - Spec Reviewer (`43e1810e-db9d-434d-bd18-3d3fa65ecb7d`): resolved both P0s (multi-turn `adjudicationTargets`/`turnUsage` in campaign/HTML/regrade; `--workspace`-free fixture execution via `live-fixture-tree.ts`) and all P2s (`question-ask` telemetry reset, `/rebind` catch, early temp cleanup, real `audit`, `controlledLimitsEvidence.disposition` defaulting to `'unknown'`, separate countRequestExact pacing vs fetch deadlines).
- **Independent Integration Merger Verifier** (`af5cb07d-6871-4cc8-b886-14903835d454`): Verdict **PASS** on pinned snapshot `.agent-work/merger-t036-t040-snapshot.json` (`45/45` files unchanged pre- and post-mutation). Confirmed zero edits to locked paths, `38/38` `src/`/`eval/` files `<= 20,000` bytes, `6/6` T036–T040 suites passing (`17/17` TS source and `17/17` fresh `dist/`), and **4/4 isolated 1-by-1 mutant kills with byte-for-byte restore** (`question-workspace-snapshot.ts` pass-2 check, `question-provider-gemini.ts` 429 handling, `grade-admission.ts` `model-assisted` on live tier, `report-html.ts` `<` XSS escaping).
- **Static & Test Verification (after final fixes)**: Clean `dist/` removed then `pnpm run build`, `pnpm run typecheck`, `pnpm run lint`, and `pnpm run format:check` exited `0`; 13 question runtime suites passed `171/171` on TS source and `171/171` on fresh `dist/`; `question-evaluation.test.ts` + `question-project-evaluation.test.ts` passed `32/32` on TS source and `32/32` on fresh `dist/` (unsandboxed for symlink and loopback HTTP).

## Phase 11 (T042) Standalone Ragas Supplemental Evaluation (offline/controlled tier)

2026-12-10, branch `feat/rag-live-quality-acceptance` over `c3469c4` (amended after `4417bdf`, `e73d0fe`, and post-`ragas-pilot-02` decisions). Integrates 1-rep × 45-case live admission alongside an isolated Python Ragas evaluator (`eval/ragas/`, `uv` venv `eval/ragas/.venv`, `ragas==0.4.4`, `instructor==1.18.0`, `google-genai==1.75.0`, `openai==2.54.0`, `pytest==9.2.0`) prior to `T041` with zero live API calls, zero new `npm` dependencies, and locked Mục 5 / `cases.ts` / `shared.ts` / `grade-admission.ts` untouched.

- **1-Repetition × 45-Case Live Support & Diagnostics**: `eval/questions/{compare,live-campaign,live-campaign-regrade}.ts` + `src/cli/question-eval.ts` admit `1`–`3` live repetitions (`--repetitions 1` default for `45` cases: `33` behavior + `9` held-out = `42` live runs + `3` controlled-only `limits-01..03`), keeping all deterministic checks (`grade.ts`) and human adjudication unchanged. `src/runtime/question-provider-gemini{-diag,}.ts` capture `suppliedContexts` per turn without mutating `QuestionResultV1`, plus per-case progress and sanitized `errorDetail` / `pauseDetail`.
- **Standalone Python Evaluator (`eval/ragas/{ragas_rate_limiter,ragas_schema,ragas_scorer,evaluate_ragas,translate_report_vi,test_evaluate_ragas,test_ragas_rate_limiter_and_vi}.py`)**: Defaults to `gemini-3.5-flash-lite` + `gemini-embedding-001` (`--max-workers 1`) under dedicated `RAGAS_EVALUATOR_API_KEY`; wraps SDK `generate_content`/`embed_content` with `>= 5.0s` min LLM spacing + separate PT-day quotas (`12 RPM / 220k TPM / 480 RPD` LLM; `80 RPM / 25k TPM / 900 RPD` embedding); supports `--sample-15` (`9` held-out + `6` representative behavior cases: `exact-01`, `paraphrase-02`, `flow-04`, `architecture-03`, `session-01`, `unsupported-02`) marking outside cases `not-run (outside-ragas-sample)` transparently; pauses on `429`/quota exhaustion without retries or re-scoring completed metrics under sample-bound `--checkpoint`/`--resume` (exit code `2`); adds SHA-256 cached Vietnamese display translator (`question-campaign-display-vi/1`, `affectsGrading: false`); emits `question-ragas-evaluation/1` (`role: 'supplemental-advisory'`, `replacesAcceptanceGate: false`).
- **Vietnamese JSON + Interactive HTML Integration**: `eval/questions/{live-campaign-i18n,live-campaign-ragas,live-campaign-regrade,report-html-i18n,report-html,report-html-assets}.ts` + `src/cli/{question-eval,question-eval-commands}.ts` add `question-eval merge-ragas` and `regrade --ragas --translations`, validating `sampling` and `displayVi` overlays strictly (`replacesAcceptanceGate === false`, `affectsGrading === false`), preserving original data & deterministic/human verdicts unchanged, and rendering Vietnamese UI, manual rubric guide, 5 Ragas metric explanations, `#ragas-summary` sampling scope, clear error banners, and global/per-field `Xem bản gốc` toggles via DOM `textContent`.
- **Observed Verification**: `eval\ragas\.venv\Scripts\pytest.exe eval\ragas -v` passed `10/10`; clean `dist/` removed then `pnpm run build`, `pnpm run typecheck`, `pnpm run lint`, `pnpm run format:check`, `node scripts/ci/check-context.mjs`, and `node scripts/agents/planning-workflow.mjs validate --dir specs/008-retrieval-augmented-generation` exited `0`; 8 question suites (`question-{rate-limiter,workspace-snapshot,provider-gemini,host,live-evaluation,live-campaign,ask-cli,comparison}`) passed `44/44` on TS source and `44/44` on fresh `dist/` (including offline Python `--dry-run` -> `merge-ragas` round-trip); all staged implementation files pass `pnpm run check:staged-size` (`<= 20,000` bytes). Real API calls and `T041` execution remain gated.

## 2026-12-10 — Pilot 03 live verification and corrective amendments

### Product Large budget and live profile

- Increased the product Large indexing deadline to 20 minutes
  and task active-time budget to 25 minutes.
- Aligned the live evaluation profile with the product Large
  profile while preserving controlled fixture profiles.
- Retried `flow-04` successfully:
  - Outcome: `answered`.
  - Latency: `274,292 ms`.
  - Model calls: `1`.
  - Rate-limit wait: `0 ms`.

### Ragas supplemental evaluation

Gemini 3.1 Flash Lite returned HTTP 503 errors.
Gemini 3.5 Flash Lite successfully evaluated all five metrics:

| Metric | Score |
|---|---:|
| contextPrecision | 0.5 |
| contextRecall | 1.0 |
| faithfulness | 1.0 |
| responseRelevancy | 0.801763 |
| factualCorrectness | 0.0 |

Manual inspection confirmed that the supplied context contained
the order identifier comparison and pending-status assertion.
The answer addressed the identifier comparison directly without
including the additional pending-status assertion.

This discrepancy reinforces the need for mandatory human
adjudication. Ragas remains supplemental and non-gating.

### Vietnamese report translation and merge

- Resolved HTTP 400 by replacing `thinking_budget=0` with
  `thinking_level="MINIMAL"` in `translate_report_vi.py`.
- Successfully executed Vietnamese report translation.
- Successfully merged the campaign, Ragas, and translation reports.
- Manually verified Vietnamese readability and supplied-context
  presentation in the merged HTML report.

### Acceptance boundary

These are pilot observations, not official T041 acceptance.
The full 45-case campaign, held-out inventory, mandatory human
adjudication, controlled-limit evidence, and final acceptance
remain pending.
