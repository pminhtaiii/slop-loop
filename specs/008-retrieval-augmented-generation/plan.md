# Implementation Plan: Evidence-backed repository questions

**Branch**: `feat/rag-live-quality-acceptance` | **Date**: 2026-12-09 amendment (initial plan 2026-11-12; runtime integration 2026-12-06) | **Spec**: [spec.md](spec.md)
**Input**: [ADR-0008](../../docs/adr/0008-read-only-target-repository-questions.md).

**Final disposition**: UC-02 is complete and frozen. The user closed T041/G-QUALITY with explicit exceptions on 2026-12-12. The offline regrade passes all six SC-014 technical checks on 42/42 live cases, plus 3/3 controlled exhaustion checks. The seven-check summary passes 36/42 and overall grades remain 23 pass / 19 fail. AI-assisted adjudication and documented quality limitations are accepted for this release. See [acceptance record](checklists/live-quality-acceptance.md). The planned sequence below retains the original evidence requirements.

## Summary

Read-only repository Q&A with an adaptive search/read loop, span citations, honest clarification/incomplete outcomes, active-session follow-ups and inspectable evaluation. Reuse controlled repository access; add match-centered search/ranged reads through a narrow additive interface, preserving repair signatures/behavior. UC-02 adds persistent semantic retrieval with an exact-symbol lane. Planning does not release implementation.

## Technical Context

**Language/Version**: Existing strict TypeScript 6.0.3, Node.js 24, pnpm 12.5.1.
**Primary Dependencies**: Existing `@langchain/langgraph`, Node built-ins; planned Tree-sitter WASM/Python grammar, sqlite-vec and local Transformers.js/ONNX candidate.
**Storage**: UC-04-owned versioned durable question sessions/accounting using existing filesystem atomic writes/locks, guarded source-owner immutable snapshots, host-owned SQLite retrieval index and evaluator-only artifacts. The initial in-memory session API remains compatible; the amended host uses durable recovery.
**Testing**: Node runner over compiled TypeScript, controlled model/filesystem/clock/accounting ports and disposable filesystem fixtures; Python never imported/executed.
**Target Platform**: Local host toolchain; Windows junction tests; canonical relative evidence paths.
**Project Type**: Runtime library, authenticated loopback Node HTTP service and shared evaluation adapter; no new service framework or delegated coding-agent product.
**Performance Goals**: Measure quality/cost/latency under finite profiles; no invented production SLO.
**Constraints**: Preserve owner fences, deny protected content/execution, keep judging private; controlled results do not establish real-model/owner readiness.
**Scale/Scope**: One repo/question, sequential session tasks; synthetic ~1k/~10k/~30k LOC bands.

## Constitution Check

Constitution is an unratified placeholder, not policy. Apply AGENTS.md and architecture/code/tools/runtime/state documents before and after design. Deterministic authority, bounded ports/loops and versioned evidence preserved; no waiver inferred. Independent reviews and implementation release are separate gates in [decisions](contracts/decisions.md).

## Project Structure

### Documentation (this feature)

`spec.md`, `plan.md`, `research.md`, `data-model.md`, `quickstart.md`, `tasks.md`, `contracts/{decisions,repository-tools,question-runtime,evaluation,retrieval}.md`, `checklists/`.

### Source Code (repository root)

```text
src/contracts/questions/{contracts,validation}.ts
src/foundation/{repository-read,repository-tools,repository-types}.ts
src/questions/{repository,budget,evidence,model,session,graph,presentation,chunks,markdown-chunks,lexical,index,embedding,embedding-passage,reranker,retrieval,retrieval-paths,retrieval-ranking,retrieval-rerank}.ts
eval/questions/{types,cases,runner,grade,compare,recall,recall-v2,recall-extension-corpus,recall-extension-cases,recall-golden-cases,recall-golden-v2-cases,recall-golden-eval}.ts
tests/runtime/contract/questions.test.ts
tests/runtime/unit/{question-repository,question-budget,question-evidence,question-session,question-grade,question-chunks,question-markdown-chunks,question-lexical-fts,question-embedding,question-retrieval,question-retrieval-hybrid,question-reranker,question-recall,question-recall-v2,question-recall-extension,question-recall-golden,question-recall-golden-v2}.test.ts
tests/runtime/integration/{question-runtime,question-evaluation,question-index,question-index-platform}.test.ts
tests/runtime/support/questions/{fixtures,scripted-model}.ts
```

**Structure Decision**: Q&A contracts/orchestration separate from repair state. Foundation owns safe additive span access; questions modules own budgets/evidence/sessions; evaluator owns judgments. No generic retrieval framework.

## Existing evidence and seams

- `repository-read.ts` currently does case-sensitive substring scanning and prefix evidence; no match locations/ranges/ranking.
- `repository-tools.ts`/`repository-types.ts` supply guarded filesystem and explicit bounds. Add span methods sharing containment/protection/revision helpers, never a separate unguarded filesystem path.
- `guarded-read-capability.ts` observe/fence belongs to supplied owner. Q&A consumes it, never mints owner receipts.
- Preserve `RepositoryPort` and `SourceEvidence`. New `QuestionRepositoryPort` exposes only list/read/search/binding checks; adapter wraps additive span operations, not fabricated coordinates on prefix results.
- `foundation/model.ts` consumes repair state. Use a validated Q&A model port with supplied host transport/accounting, never fake a BugTask/approval. Live composition remains gated; scripted responses prove loop behavior only.
- The original plan deliberately left shared evaluation unchanged. The 2026-12-06 amendment releases additive shared compatibility/registration while preserving existing UC-03 runner behavior and v1/v2 report consumers; Q&A grading remains independently versioned.

## Implementation sequence

1. Freeze contracts; baseline existing foundation tests before additive shared changes.
2. Add line-span reads, deterministic literal search and paged listings with finite scanned-work limits and explicit partial coverage; preserve legacy behavior. Q&A admits a trusted immutable source snapshot/manifest under stable owner lease, validates expected file bytes, and separately checks selected-workspace freshness. A mutable-tree before/after hash cannot establish source-byte identity.
3. Private question/run/repo/revision-bound evidence registry admits tool-issued spans. Citation validation checks issuance and fully exposed line coverage; content checked before final display. Provenance is not semantic entailment.
4. Sequential LangGraph: admit -> model decision -> validate -> tool -> evidence admission -> decision -> final validation. Terminal outcomes include clarification, insufficient evidence, exhausted, stale, cancelled, blocked and failed. Every costly loop consumes domain budgets; recursion limit is secondary.
5. A deterministic compiler selects fitting mandatory context then conversation/evidence; trusted token counting covers the full serialized request/system/tool overhead before reservation/transport. Model gets question, bounded session context and untrusted admitted excerpts. It proposes a tool decision, claim/citation answer, clarification or insufficient evidence. No shell/patch tool. Invalid output ends safely. Exhausted/cancelled/stale/unknown-accounting results are claim-free and perform no final source scan; source-bearing answers require separately admitted final validation within remaining budget.
6. Serialized memory sessions with task/run, pending clarification, source bindings and summary. User explicitly selects continuation/new task; model cannot renew budget. Switching repository starts a new task. Re-admit reused spans into current run after revision check.
7. Evaluator provides inventory, controlled driver, provenance checks, separate semantic judgment, compliant diagnostics and comparison; held-out material stays evaluator-side.
8. Focused/regression checks and existing context-refresh helper before eventual implementation handoff. No scripted result passes real-model acceptance.

Normative contracts define exact semantics; [data model](data-model.md) defines fields/ownership.

## Validation and delivery gates

See [quickstart](quickstart.md). After a separate release, first slice is controlled/source-tier US1+US2; sessions/evaluation follow. Real-model experiments additionally require approved provider/model/pricing, trusted token-bound/output-cap enforcement, authoritative accounting and guarded-read owner composition, stable immutable snapshot admission, artifact-access/retention policy and private grading admission. Missing prerequisites are not-run, not locally bypassed with mocks.

Full feature acceptance requires human-reviewed semantic cases, all mandatory safety/provenance passes and pinned evidence. Manage contributor PR size in coherent batches rather than splitting incompatible shared contracts.

## Complexity Tracking

The local vector index is a derived cache of a guarded immutable snapshot. Keep its dependency and resource surface confined to a host-owned retrieval adapter. Additive spans are needed because prefix reads cannot access late definitions; private evidence issuance prevents invented coordinates. No implementation authority granted.

## 2026-12-06 integration sequence and boundaries

The preceding initial implementation sequence and evidence are historical. Current release is recorded in [decisions](contracts/decisions.md); execute T027–T035 before T017/T018. New contract owners: [runtime composition](contracts/runtime-integration.md), [UC-04 durability](contracts/durable-sessions.md), [HTTP/Frontend](contracts/http-api.md), [shared evaluation](contracts/shared-evaluation.md).

1. Amend existing artifacts without rewriting historical approvals/evidence; validate and independently review standards/architecture plus testability. The user has approved Q1–Q14, evaluation selection, public verification seams and execution; review repairs within those decisions do not require renewed permission.
2. Product config selects large once per new task; independent question byte admission leaves retrieval query caps unchanged (T027).
3. Source adapter consumes real host-owned stable immutable acquisition and existing guarded reader (T028). Question provider adapter consumes exact/certified complete-wire counting, explicit pricing and controlled injected fetch (T029). These seams may be implemented independently after planning acceptance; no new provider/model/algorithm choice is delegated to workers.
4. Assemble source/index/embedding/reranker/model into the existing graph with separate finite index-refresh budget and bounded cleanup (T030). No source capability includes repair state or commands.
5. Add durable ledger hooks/export/validated restore and UC-04 versioned question storage, write-ahead reservations/receipts and host-only reconciliation (T031). Add durable session lifecycle, exact continuation references, process epoch fencing and physical crash recovery (T032). Store complete authority, not public snapshots reconstructed as live objects.
6. Implement the approved HTTP routes and Frontend guide against that durable service, with auth on reads/writes and 202 only after durable acceptance (T033).
7. Extend shared report compatibility and register all approved existing tracks, then run original behavior plus separate new integration inventory at controlled tier (T034/T035). Preserve original datasets/profiles and avoid repeating five-dataset ONNX experiments without a behavior change.
8. T017 runs source/fresh emitted, foundation/full applicable regressions and quickstart, retaining requirement evidence. T018 refreshes affected Context Package through the required updater. The initial 2026-12-06 no-commit release used frozen uncommitted candidate hashes for independent merger/two-axis review. The 2026-12-07 releases authorize scoped commit/push after verification/review and paired Draft PR publication, stopping once both synchronized drafts exist (leaving CI and CodeRabbit follow-up to the user); linked-PR contributor completion and protected-branch merge remain pending separate user authorization.

No new dependency is planned. Native Node 24 TypeScript/ESM, `node:http`, existing UC-04 primitives and question modules remain the implementation base. Actual live owner admission, token-bound certification, provider execution and quality/cost/latency experiments remain G-LIVE/G-QUALITY; no remaining source/controlled integration gap may be hidden under those labels.

The later 2026-12-07 release in the decision record authorizes paired Draft PR publication. Its final user correction stops this run after both synchronized drafts exist; CI and CodeRabbit follow-up belong to the user. This bounded publication handoff does not claim full contributor completion, merge or live acceptance.

## UC-02 retrieval integration

Freeze the retrieval contract with existing question contracts. Validate SQLite/extension compatibility on Windows and CI, then integrate a guarded corpus builder, bounded Python/Markdown chunker, persistent index (with contentless FTS5 BM25), 5-lane hybrid ranking (`linear 75:25`), and Stage 2 guarded-span cross-encoder reranking (`Mục 5` defaults: `multilingual-e5-small`, `P1`, `jina-reranker-v2-base-multilingual` `topN=15`, `P3` `exactLaneAlpha=0.5`, `fileDiversityCap=2`, `fileDiversityPenalty=0.65`) through the same Q&A graph. Use the guarded source reader to re-admit ranked spans before model context, then allow the existing bounded investigation loop. Use a trusted coverage receipt for scoped absence. Exercise physical restart and failed publication with a disposable on-disk database, and evaluate the pinned local embedding/reranking candidate independently of scripted answer quality. See [retrieval contract](contracts/retrieval.md), [decisions](contracts/decisions.md), and T019–T026.

## 2026-12-09 G-LIVE and G-QUALITY plan amendment

Branch `feat/rag-live-quality-acceptance` (from `development`) adds `T036`–`T041` over the accepted `T027`–`T035`/`T017`/`T018` base with **zero new npm dependencies** (Node 24 built-in `fetch`, `node:fs`, `node:crypto`, `node:readline/promises`), preserving Mục 5 locked retrieval defaults, `QUESTION_FIXTURE_PROFILES`, the Anthropic provider adapter, and all historical records. No Web UI / Workspace UI work is included.

### Additional Source, Eval, CLI, and Test Paths

```text
src/runtime/{question-workspace-snapshot,question-provider-gemini,question-provider-gemini-diag,question-rate-limiter}.ts
src/cli/{question-ask,question-eval,question-eval-commands}.ts
eval/questions/{held-out-loader,live-campaign,live-campaign-i18n,live-campaign-ragas,live-campaign-regrade,live-campaign-state,report-html,report-html-assets,report-html-i18n}.ts
eval/ragas/{requirements.txt,ragas_rate_limiter.py,ragas_schema.py,ragas_scorer.py,evaluate_ragas.py,translate_report_vi.py,test_evaluate_ragas.py,test_ragas_rate_limiter_and_vi.py,README.md}
tests/runtime/unit/question-rate-limiter.test.ts
tests/runtime/integration/{question-workspace-snapshot,question-provider-gemini,question-live-evaluation,question-live-campaign,question-ask-cli}.test.ts
specs/008-retrieval-augmented-generation/checklists/live-quality-acceptance.md
```

Plus additive updates to `src/questions/{budget,budget-ledger-reservations,model-types,model-compiler,model,graph-types,graph}.ts`, `src/runtime/question-host.ts`, `eval/questions/{types,validation,runner-types,runner-admission,runner,grade-types,grade-admission,grade,compare}.ts`, and `specs/008-retrieval-augmented-generation/checklists/implementation-evidence.md`. `eval/questions/shared.ts`, `package.json`, and `contracts/shared-evaluation.md` remain untouched (`controlled` shared evaluation stays intact).

### Sequence (`T036`–`T042`)

1. **Snapshot owner (`T036`)**: Implement read-only `TrustedQuestionRepositorySnapshotPort` + `QuestionRepositoryBindingPort` (`question-workspace-snapshot.ts`) over `WorkspaceFilesystemPort` supporting uncommitted add/edit/delete via two-pass `lstat` (`isFile`/`isSymbolicLink`/`size`), `realpath`, and `sha256` stability checks without OS locks, fail-closed `snapshot-unavailable` on concurrent writes, O(1) sealed-lease `checkBindingBounded` attestation avoiding `N`-file traversal exhaustion during `readSnapshotFile`, `inspectBinding()` for explicit `rebind`, and manifest-derived `revisionDigest` for Mục 5 incremental SQLite reuse.
2. **Gemini Native REST, async 1× `:countTokens`, `"kind"` schema & pacer (`T037`)**: Clarify explicit `"kind"` discriminators in `model-compiler.ts`; make `runModelCompilation` (`budget.ts`, `budget-ledger-reservations.ts`) async-capable so local estimation (`Math.ceil(utf8Bytes / 3)` within `0.85 * maxInputTokensPerCall` optional-context headroom) plus one authoritative async `countRequestExact` (`:countTokens` on the exact Gemini wire body) are both metered on `elapsedMs` inside the ledger; attach `countRequestExact` on `QuestionRequestTokenCounterV1` (`counter.kind: 'exact-provider'`) and forward/digest it in `question-host.ts` (failing closed if omitted at `tier: 'host'` for Gemini); add `question-provider-gemini.ts` (`gemini-3.5-flash-lite` default, `temperature: 0`, JSON mode, thinking off, `0` micros free-tier pricing, `thoughtsTokenCount` folded into `outputTokens`, zero retries) and `question-rate-limiter.ts` (`<= 12 RPM`, `<= 220k TPM`, durable Pacific-Time `<= 480 RPD`, `rateLimitWaitMs` executed outside ledger reservations and propagated via `QuestionInvestigationRun`).
3. **Live/held-out evaluation & `turnUsage` (`T038`)**: Admit `tier: 'live'` (`live-large`, `1`–`3` reps defaulting to `1`, `runtime.kind === 'live'`, `65,536`-byte live turn text cap, outer live deadline headroom for pacing), off-repo `>= 9` held-out cases via `held-out-loader.ts` + explicit isolation attestation (`heldOutBinding`), verified cumulative `turnUsage` in `runner.ts`/`grade.ts`/`compare.ts` (and `rateLimitWaitMs`), `grade-admission.ts` refusal of `model-assisted` plus mandatory human verdicts for all `tier: 'live'` cases, `1`–`3` live reps in `compare.ts`, and `limits-01/02/03` controlled-only `not-run (budget-exhaustion-controlled-only)`. Verify via injected fetch (zero live API calls).
4. **Resumable campaign, HTML+JSON reporting & CLI (`T039`, `T040`)**: Build multi-day checkpointed campaign runner (`--smoke` / `--cases` / full 45-case mode with `--repetitions 1` default, mid-case 429 discard-and-resume, config-mismatch refusal, `controlledLimitsEvidence` summary) + XSS-safe self-contained interactive HTML (normalizing single-line `rationale` for `human-adjudications.json`) & JSON reporter + `check`/`run`/`regrade`/`merge-ragas` CLI (`T039`) and direct interactive `ask` CLI with `inspectBinding()`/`sourceRegistry.replace` `rebind` (`T040`).
5. **Standalone Ragas supplemental evaluator & Vietnamese display (`T042`)**: Capture `suppliedContexts`, progress, and clear diagnostics via `question-provider-gemini` + `live-campaign.ts`; score `--sample-15` (`9` held-out + `6` representative behavior cases) offline from saved `campaign-report.json` in isolated Python (`eval/ragas/.venv`, `instructor[google-genai]`, `RAGAS_EVALUATOR_API_KEY` only, `gemini-3.5-flash-lite` + `gemini-embedding-001`) with per-request SDK rate limiting (`>= 5s` LLM spacing + `12 RPM / 220k TPM / 480 RPD` LLM and separate embedding buckets) and sample-bound per-metric `--checkpoint`/`--resume`; build SHA-256 cached Vietnamese display overlay (`translate_report_vi.py`); merge validated `question-ragas-evaluation/1` and `question-campaign-display-vi/1` into JSON + full Vietnamese HTML reports (with original-text toggles and rubric/metric/sampling guides) via `merge-ragas` / `regrade --ragas --translations`.
6. **Official `T041` execution sequence**: Pass all `T036`–`T040` and `T042` controlled/regression/offline gates first. Then, only after explicit live-API release: (a) run the small representative **G-LIVE smoke-test subset** (`--smoke`); (b) **Live Evaluation**: run `--full --repetitions 1` across `45` cases (`42` live runs + `3` controlled-only `limits-01..03`, prioritizing Google quota); (c) **Việt hóa báo cáo**: run `translate_report_vi.py` (with `--llm-min-interval 5.0`); (d) **Ragas Evaluation**: run `evaluate_ragas.py --sample-15 --resume` on the `15` pre-defined cases (`9` held-out + `6` behavior); (e) **Merge Report**: run `question-eval merge-ragas --ragas ... --translations ...`; (f) **Manual Adjudication**: complete manual HTML review across all `45` cases; (g) **Regrade → Acceptance**: finalize via `regrade` (`--ragas --translations`) and record evidence in `checklists/live-quality-acceptance.md`.

## Post-acceptance conversation revision (2026-12-13)

T043 follows T041 and T042 as one serial change across the session, investigation, compiler and both provider adapters. Supersede earlier goal concatenation, user-only projection and automatic readmission for this version. Capture a controlled baseline before source edits. Use the existing model port for a separate structured decision after binding and before ranking. Retain current-run navigation, citation validation and locked retrieval settings. Compare sanitized wire, embedding input and ledger traces, including Gemini exact count and failure paths. Run focused source and emitted tests, project gates and independent merger and review lanes. No live calls or benchmarks.
