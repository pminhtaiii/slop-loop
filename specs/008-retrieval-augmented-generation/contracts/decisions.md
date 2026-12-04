# Scope and authorization decisions

## 2026-12-04 — Locked UC-02 default retrieval configuration (Mục 5)

Following the un-tuned one-shot Step 6 evaluation on the independent Golden Dataset `uc02-retrieval-golden-v2` (`0.9688` Macro Recall@5 on `multilingual-e5-small` vs `0.8750` on `multilingual-e5-base`, `4/4` unanswerable, `refreshVerified: true`), the user officially approved locking the default UC-02 retrieval pipeline (`Mục 5`) at `source/controlled-test tier` with zero further tuning on Golden Dataset v2:

- **Locked default pipeline (`Mục 5`)**:
  - **Embedding model**: `multilingual-e5-small` (`384d`, `512` max tokens; `DEFAULT_LOCAL_EMBEDDING_VARIANT` in `src/questions/embedding.ts`).
  - **P1**: Compact `formatQuestionEmbeddingPassage` (`src/questions/embedding-passage.ts`) + identical `(path, startLine, endLine)` span deduplication (`src/questions/retrieval-ranking.ts`).
  - **Stage 1 fusion**: `linear` (`DEFAULT_FUSION_MODE = 'linear'`), `75% Cosine + 25% BM25` (`DEFAULT_FUSION_WEIGHTS = { semantic: 0.75, lexical: 0.25 }`).
  - **Stage 2 reranker**: `jina-reranker-v2-base-multilingual` (`DEFAULT_LOCAL_RERANKER_VARIANT` in `src/questions/reranker.ts`, `DEFAULT_LOCAL_RERANKER_ONNX_PATH = 'onnx/model_quantized.onnx'`), `rerankTopN = 15` (`DEFAULT_RERANK_TOP_N = 15`).
  - **P3 rerank policy defaults**: `DEFAULT_RERANK_POLICY = { exactLaneAlpha: 0.5, fileDiversityCap: 2, fileDiversityPenalty: 0.65 }` (`src/questions/retrieval-rerank.ts`), preserving explicit caller overrides (`{ exactLaneAlpha: 1, fileDiversityPenalty: 1 }`) for opt-out/ablation parity.
- **Additive host options & empirical preservation**: `multilingual-e5-base` (`768d`), `bge-reranker-v2-m3`, `rrf` (`fusionMode: 'rrf'`), and explicit `rerankPolicy`/`fusionWeights`/`rerankTopN` overrides remain supported as additive opt-in configurations. All recorded Config 1–10, Stage A–C, Development Dataset (`uc02-retrieval-golden-v1`), V2/V2.1, and Step 6 Golden Dataset (`uc02-retrieval-golden-v2`) empirical records remain unmodified with zero post-hoc tuning.
- **Remaining gated scope**: `T017–T018`, `G-LIVE`, `G-QUALITY`, live LLM answer quality, durable sessions, and protected-branch merges remain separately gated; contributor PR publication targets `development` under human merge decision.

## 2026-12-04 — Independent Golden Dataset (`uc02-retrieval-golden-v2`) lock and Step 6 one-shot evaluation

Following user approval of Stages A–C tuning (`P1` compact passage + span dedup at `0a495f0`, `P2` opt-in RRF + `MAX_RERANK_TOP_N = 40` at `7018da6`, and `P3` exact-lane Stage 1+2 blending + soft per-file diversity at `f5ac3d3`), the user explicitly reviewed and approved all `20` cases (`16` positive + `4` unanswerable) of the independent Golden Dataset `uc02-retrieval-golden-v2` and authorized locking it for Step 6 one-shot evaluation:

- **Locked independent dataset (`5e791bbb7162c0752466679f53aac61989b4bbdc`)**: Created `eval/questions/recall-golden-v2-cases.ts`, updated `eval/questions/recall-golden-eval.ts`, and added `tests/runtime/unit/question-recall-golden-v2.test.ts` (`210/210` UC-02 unit tests passing in TS and `dist/`). Zero case/span overlap with `uc02-retrieval-golden-v1` (Development Dataset), `V2 Real`, or `Extension V2.1`; all `4/4` `cross-file-flow` cases span `>= 2` files; `#12`/`#13` bypass exact lanes `1–4` to test Lane-5 BM25; all `26/26` positive spans are single-chunk contained after `P1` and revalidated against an independent `v2Golden` edit (`flight_agent/failure_modes.py` + `flight_agent/pricing.py` - `tests/test_models.py`).
- **One-shot Step 6 evaluation (no post-hoc tuning)**: Evaluated the locked pipeline (`P1` + `linear 75:25` + `jina-reranker-v2-base-multilingual` `topN = 15` + `P3` `{ exactLaneAlpha: 0.5, fileDiversityCap: 2, fileDiversityPenalty: 0.65 }`, `3` deterministic repetitions) on both `multilingual-e5-base` (`Recall@5 = 0.8750`, `4/4` unanswerable, `refreshVerified: true`, `Gap = 0.6313`, `p50 = 1,296.25 ms`, `Peak RSS = 1,859.21 MB`) and `multilingual-e5-small` (`Recall@5 = 0.9688`, `4/4` unanswerable, `refreshVerified: true`, `Gap = 0.6500`, `p50 = 1,422.55 ms`, `Peak RSS = 1,412.60 MB`), recorded in [retrieval-evaluation-v2-2.md](../checklists/retrieval-evaluation-v2-2.md).
- **Default configuration gate (`Mục 5`)**: Default selection proposal is presented for explicit user approval; `src/` production defaults (`384`d / `120,000 ms`, default `rerankPolicy` off), `T017–T018`, `G-LIVE`, `G-QUALITY`, durable sessions, and protected-branch merges remain separately gated until user confirmation.

## 2026-12-04 — 10-config completion, Development Dataset conversion, and adjusted tuning workflow

After completing Configs 9–10 (`bge-reranker-v2-m3` on lock `0410f9fb83092a3fd89067198c6885ff5263063c`) and reviewing all `10` configurations, the user approved updating the workflow without altering questions, gold spans, acceptance thresholds, or prematurely locking default settings (`Mục 5`):

- **10-configuration record & Step 4 Step-1 completion**: Record Configs 1–10 honestly in [retrieval-evaluation-v2-2.md](../checklists/retrieval-evaluation-v2-2.md) alongside a quantitative read-only Stage 1 vs Stage 2 failure root-cause analysis.
- **Reclassify `uc02-retrieval-golden-v1` to Development Dataset**: Because all `6` reranked configs peaked at `0.7813` (`< 0.80` target), reclassify `uc02-retrieval-golden-v1` (`20` cases: `16` positive + `4` unanswerable) as the **Development Dataset** (`DEVELOPMENT_V1_DATASET_ROLE = 'development'`, bit-identical cases, gold spans, and `inventoryDigest`) for failure analysis and hyperparameter tuning to prevent leakage before creating a new independent `20`-case Golden Dataset (`3–5` unanswerable).
- **Pre-tuning gate**: Present grounded optimization proposals (`P1–P4`) for explicit user approval before executing Step 4 hyperparameter tuning (`>= 80%` target on Development Dataset while preserving V2 Synthetic/Real/Extension gates), Step 5 independent Golden Dataset creation, Step 6 one-shot un-tuned Golden evaluation, or `Mục 5` default configuration locking. `T017–T018`, `G-LIVE`, `G-QUALITY`, durable sessions, and protected-branch merges remain separately gated.

## 2026-12-03 — Additive BGE-Reranker-V2-M3 comparison (Configs 9–10)

After reviewing the completed 8-configuration Wave 2 results on `feat/rag-reranking-and-golden-dataset` (`94f82c7811356fca268aec6b3047a068f96b53bc`), the user approved a bounded 5-step continuation at `source/controlled-test tier` without re-running Configs 1–8 or releasing default configuration selection:

- **Step 1 (8-config Jina record)**: Record the complete 3-repetition empirical results for Configs 1–8 in `specs/008-retrieval-augmented-generation/checklists/retrieval-evaluation-v2-2.md` while keeping `.agent-work/2026-12-02/rag-reranking-and-golden-dataset/matrix-e5-{small,base}.json` unaltered.
- **Step 2 (Additive `bge-reranker-v2-m3` support)**: Extend `LocalQuestionRerankerVariant` and `LOCAL_RERANKER_VARIANTS` in `src/questions/reranker.ts` additively for `'bge-reranker-v2-m3'` (`maxTokens: 1024`, `maxModelBytes: 700 MiB`, host-pinned single quantized ONNX file `onnx/model_quantized.onnx` outside target roots) with unit test coverage and without altering Stage 1, fusion weights, `graph.ts`, or `jina-reranker-v2-base-multilingual` behavior.
- **Steps 3–5 (2-config BGE matrix, 10-config synthesis, gated default)**: Evaluate only Configs 9 & 10 (`multilingual-e5-small` + `75:25` + `bge-reranker-v2-m3`, and `multilingual-e5-base` + `75:25` + `bge-reranker-v2-m3`, 3 repetitions) into separate output files (`matrix-bge-e5-{small,base}.json`) against unchanged Benchmark V2, Extension V2.1, and Golden Dataset inventories. Synthesize all 10 configurations in `retrieval-evaluation-v2-2.md`, keeping `Mục 5` default configuration implementation, `T017–T018`, `G-LIVE`, `G-QUALITY`, durable sessions, and protected-branch merges separately gated pending explicit user approval.

## 2026-12-02 — Wave 2 retrieval upgrade (cross-encoder reranking, fusion weights, `graph.ts` lexical forwarding, Golden Dataset)

After merging Wave 1 (`00980e19`, PR `#345`), the user explicitly authorized branch `feat/rag-reranking-and-golden-dataset` from `development` (`00980e19`) to design, implement, and benchmark the second UC-02 retrieval upgrade at `source/controlled-test tier`, keeping production default selection (`Mục 5`) gated until experimental review and separate user approval:

- **Two-stage cross-encoder reranking (Decisions 1A, 1A-2, 2A)**: Introduce `QuestionRerankerPort` (`src/questions/reranker.ts`) with host-pinned local ONNX inference for `jinaai/jina-reranker-v2-base-multilingual` (tokenizer + quantized ONNX pinned outside repository roots via SHA-256) alongside `createControlledQuestionReranker` for deterministic tests. Stage 2 (`src/questions/retrieval-rerank.ts`) reads up to `rerankTopN` (5–30, default `15`) validated spans strictly through guarded `options.repository.readSpan()` (no raw text persisted in SQLite, no evidence authority issued prior to Top-5 selection, zero charges to LLM `maxToolCalls`), normalizes cross-encoder logits with `sigmoid(logit)` into `(0, 1)`, and preserves strict 5-lane priority (`exact-symbol-path > exact-qualified > exact-simple > exact-path > semantic`) by reranking within each lane. Raise contract `maxRetrievalDeadlineMs` ceiling in `src/contracts/questions/validation/admission.ts` from `10,000 ms` to `30,000 ms` without modifying `QUESTION_FIXTURE_PROFILES`.
- **Configurable `Semantic : BM25` fusion weights & `graph.ts` forwarding (Decision 3A & source review fix)**: Forward `index.searchLexical`, `fusionWeights`, `reranker`, and `rerankTopN` through `createQuestionInvestigation` (`src/questions/graph-types.ts`, `src/questions/graph.ts`, `src/questions/graph-investigation.ts`) into `createQuestionRetrieval` (`src/questions/retrieval.ts`, `src/questions/retrieval-ranking.ts`), resolving the dropped `searchLexical` binding in `graph.ts`.
- **Golden Dataset & 8-config matrix + 20-minute host index ceiling (Decisions 4A, 5A, 6A)**: Keep Benchmark V1, Benchmark V2 (`eval/questions/recall-v2*.ts`), Extension V2.1 (`eval/questions/recall-extension-*.ts`), and `QUESTION_FIXTURE_PROFILES` (`eval/questions/cases.ts`) bit-identical. Add a non-overlapping 20-case `uc02-retrieval-golden-v1` dataset over pinned `SE373-Flight-Agent` (`16` positive + `4` unanswerable: `2` `confirmed-not-found`, `2` `out-of-scope-unanswerable`) in `eval/questions/recall-golden-{cases,eval}.ts`, and evaluate the full 8-configuration matrix `{e5-small, e5-base} × {75:25, 70:30} × {Rerank Off, Rerank On}` using a `1,200,000 ms` (20-minute) host indexing profile while reusing persisted SQLite+FTS5 indexes per embedding model. Final default configuration (`Mục 5`), `T017–T018`, `G-LIVE`, `G-QUALITY`, durable sessions, and protected-branch merges remain separately gated.

## 2026-12-01 — Hybrid retrieval upgrade (Markdown heading chunking, 5-lane exact path/symbol, contentless FTS5 BM25)

After closing Benchmark V2 (`0e85a4c5`, PR `#340`), the user explicitly authorized branch `feat/rag-hybrid-retrieval-bm25-markdown` from `development` (`0e85a4c5`) to implement and empirically evaluate three retrieval upgrades at `source/controlled-test tier` with local 2x2 (`multilingual-e5-small` + `multilingual-e5-base`) ONNX benchmarking:

- **Markdown heading-aware chunking (`src/questions/markdown-chunks.ts`, `src/questions/chunks.ts`)**: Split `documentation` `.md` files by ATX headings (`#`–`######`) while ignoring `#` inside fenced code blocks (```` ``` ```` / `~~~`), falling back to blank-line paragraphs then lines within the existing `60`-line / `4,096`-byte / `512`-token bounds. Include ancestor heading breadcrumb context in `embeddingInput` while keeping `QuestionIndexedChunkV1` `symbolName: null` / `definition: null`.
- **5-lane exact symbol and exact path retrieval (`QuestionRetrievalLaneV1`, `src/questions/retrieval-paths.ts`, `src/questions/retrieval-ranking.ts`)**: Extend `QuestionRetrievalLaneV1` with priority order `exact-symbol-path` > `exact-qualified` > `exact-simple` > `exact-path` > `semantic`, prioritizing chunks matching both a queried symbol and queried file path ahead of standalone symbol or path hits.
- **Contentless SQLite FTS5 BM25 lexical scoring with secret scrubbing (`src/questions/lexical.ts`, `src/questions/index-storage.ts`, `src/questions/retrieval-ranking.ts`)**: Index secret-scrubbed tokens into SQLite Contentless FTS5 (`content=''`, `contentless_delete=1`, `unicode61 remove_diacritics 2`) — preserving the metadata-only invariant where raw source text is never stored in SQLite (or retained past commit in `staged_lexical`). Combine normalized BM25 `lex = (-bm25) / (1 + (-bm25))` with semantic cosine (`0.75 * cosine + 0.25 * lex` for the `semantic` lane, leaving pure semantic rank order untouched when `lexicalMatches` is empty).
- **Locked baseline + separate 18-case extension suite**: Keep Benchmark V1 and Benchmark V2 (`15ae2ca`) completely unchanged for clean Before/After comparison, alongside a locked 18-case extension inventory (`uc02-retrieval-extension-v2-1`: `6` file-purpose/exact-path, `6` markdown-heading-section, `6` lexical-bm25; `9` VI / `9` EN). Production defaults (`384` dims, `120,000 ms`), `G-LIVE`, `G-QUALITY`, live LLM quality, held-out admission, durable sessions, `T017–T018`, and protected-branch merge gates remain separate and unchanged.

## 2026-11-30 — Benchmark V2 multi-band retrieval evaluation release

After reviewing Benchmark V1 limitations, the user explicitly approved all 18 Benchmark V2 configuration items and authorized creating branch `feat/rag-retrieval-benchmark-v2` from `development` (`3ed7ff76`) to build and run the multi-band retrieval evaluation release (`question-retrieval-benchmark/2`):

- Synthetic gate track (`uc02-retrieval-benchmark-v2`, locked pre-measurement `inventoryDigest`: `sha256:ffeb6b5b761e67cb63aae48029dfa9341cdaf8bd9221dc988ede0e3b38a2f599`): 36 development cases across three deterministic synthetic Python bands (`small` ~1k LOC, `medium` ~10k LOC, `large` ~30k LOC), 10 positive (2 exact, 3 cross-file, 2 config, 3 post-edit) + 2 absence (1 confirmed `not-found`, 1 incomplete refusal) per band; 9/10 positive `required: true` and 1/10 optional; `>= 50%` identifier-free paraphrases (`>= 50%` required); ~50% Vietnamese / 50% English; `medium` budget profile; chunking unchanged (`60` lines, `4096` bytes, `512` tokens). Option B acceptance gate requires every synthetic band independently to achieve unrounded `Macro Recall@5 >= 0.8` and pass all 5 mandatory scenario-family gates across repetitions `1`, `2`, and `3`.
- Real open-source diagnostic track (`uc02-retrieval-benchmark-v2-flight-agent`, locked pre-measurement `inventoryDigest`: `sha256:8cbeb2f33527c0d22c043b5f34f1639c853b2b7b779cafb2f22638f03ffaec5f`): 12 development cases (2/3/2/3 positive + 2 absence) evaluated against an external host checkout of `https://github.com/quocthai912/SE373-Flight-Agent` pinned to commit `eb69398e0c1a3656eb4dbc93545aeba58ca3978f` (excluded from repo source trees). Reported separately across 3 repetitions (`diagnosticOnly: true`; not merged into synthetic Option-B acceptance).
- Primary model remains `multilingual-e5-small/q8/mean-pooling/1` (`384` dims, `512` tokens). Under the locked `15ae2caa22914769b2c96a44d8210adf10383eab` inventories, `multilingual-e5-small` scored `small: 0.95`, `medium: 0.70`, `large: 0.85` (`v2-lg-post-edit-03` failing) -> `accepted: false` (`SE373-Flight-Agent` diagnostic: `0.55`). Upon user approval of Option A, raise the vector dimension ceiling to `768` (`src/contracts/questions/validation/admission.ts` and `src/questions/index-admission.ts`), support `multilingual-e5-base` (`768` dims) in `src/questions/embedding.ts`, and evaluate `multilingual-e5-base` q8 (`512` tokens, mean pooling) against the exact locked `15ae2ca` benchmark inventories and Option-B gates without modifying any question, gold span, or `required` label. Because `multilingual-e5-base` hit `maxIndexDeadlineMs` (`120,000 ms`) during cold CPU indexing on `medium`, the user further approved raising the `maxIndexDeadlineMs` contract ceiling in `src/contracts/questions/validation/admission.ts` to `1,200,000 ms` (20 minutes) for host offline indexing while retaining default fixture profiles at `120,000 ms` and `384` dims.
- Hybrid retrieval only is measured (per user decision to skip a semantic-only diagnostic lane). Benchmark V1 (`question-retrieval-benchmark/1`) and all existing `G-LIVE`, `G-QUALITY`, live LLM quality, held-out private admission, production numeric defaults, durable sessions, T017–T018, and protected-branch merge gates remain separate and unchanged.

## 2026-11-29 — T024–T026 scoped absence, recall evaluation and local embedding benchmark release

The user explicitly requested implementation of T024–T026 in [`tasks.md`](../tasks.md) and selected `feat/rag-absence-recall-benchmark` (with full contributor workflow through paired draft PR publication). Execute T024, T025 and T026 in strict dependency order, retaining T012, T016 and T023 as accepted prerequisites.

This release covers:
- T024: host-issued scoped `not-found` absence (`"không tìm thấy trong repo"`) integration and changed-source / physical SQLite restart verification in `src/questions/graph.ts`, `src/questions/presentation.ts`, and their supporting question contract/validation modules at source/controlled-test tier.
- T025: pinned gold span containment scoring, frozen pre-read retrieval observations, budget/profile binding, partial-run refusal, and mandatory 5-scenario-family gating in `eval/questions/recall.ts`, `eval/questions/cases.ts`, `eval/questions/types.ts`, `eval/questions/runner.ts`, `eval/questions/compare.ts`, and `eval/questions/validation.ts`.
- T026: running the pinned local `multilingual-e5-small` q8 ONNX embedding retrieval experiment across 3 repetitions using artifacts stored outside the repository (`D:\UIT\PROJECT\SE373_PROJECT\CODING_AGENT\models\multilingual-e5-small`) and recording the measurements in `specs/008-retrieval-augmented-generation/checklists/retrieval-evaluation.md`.

T026 measures local embedding retrieval Recall@5 only; no real LLM or external provider transport is invoked. `G-LIVE`, `G-QUALITY`, real-model answer quality, held-out private material admission, production numeric defaults, durable question sessions, T017–T018, and protected-branch merging retain separate gates.

## 2026-11-27 — T013–T016 controlled evaluation implementation release

The user explicitly requested T013–T016 in the canonical task ledger and selected `feat/rag-evaluation-harness`. Execute T013, T014, T015 and T016 in dependency order, retaining T002 and T012 as accepted prerequisites. This release covers versioned evaluation cases/reports and finite fixture profiles, the isolated case driver and sanitized artifacts, deterministic grading with bound semantic/human adjudication, and profile comparisons at source/controlled-test tier. The approved task and evaluation contract boundaries define the public verification seams.

T017 onward, T024 absence delivery, T025 retrieval scoring, T026 embedding measurements, live provider/owner composition, held-out material admission, real-model quality, production defaults, durable sessions and protected-branch merging retain their separate gates. Missing live prerequisites remain not-run. Contributor integration, independent verification/review and paired publication follow the existing workflow.

## 2026-11-12 — Planning release

Authority: user conversation and [ADR-0008](../../../docs/adr/0008-read-only-target-repository-questions.md). Confirmed: read-only questions over a separate selected Python repo; existing tools with match-centered evidence/ranged reads; no BM25/semantic index; citations; configurable budgets selected experimentally; clarification evaluation; active-session follow-ups, one repo/investigation, no restart recovery; deterministic and human semantic judging. User requested coordinator-authored planning and independent review sub-agents using the coordinator's inherited model, not Luna.

Released now: planning artifacts, tasks, coordinator repairs and independent planning reviews. Not released: implementation, shared-owner changes, live effects, publication, production defaults, durable sessions or successor work. Task completion or clean automation grants no such authority.

## Gates

- G-PLAN: automated validation and independent standards/architecture plus testability/edge-case reviews of the current candidate; no unresolved P0/P1. Report shape alone cannot pass semantic review.
- G-IMPLEMENT: subsequent explicit user release of task IDs/paths/tier after G-PLAN. Existing feature owner gates remain unchanged.
- G-LIVE: approved provider/model/pricing, trusted complete-request token bounds/output caps, cumulative accounting, real guarded-read owner, stable immutable snapshot admission and artifact/grading admission. Missing prerequisites remain not-run; no fabricated receipts.
- G-QUALITY: pinned cases with mandatory safety/provenance passes and human-reviewed required semantic outcomes; scripted responses cannot establish LLM quality.

Production numeric budgets and accuracy/latency promises are deferred pending experiments; experiments always require finite explicit profiles.

## 2026-11-12 — Scoped planning publication

The user explicitly requested a PR and emphasized concurrent work by another agent. Released: an isolated branch from fetched development, containing only Feature 008 planning/review records, ADR-0008, the product-session glossary entry and AGENTS navigation, plus publication validation metadata. Publish a draft through the existing paired PR workflow. Do not include the other agent's runtime/Feature 007 changes or modify its checkout/index/branch. This publication release does not authorize any runtime task, production default, live-provider operation or merge.

## 2026-11-13 — UC-02 planning alignment

Authority: user-provided UC-02 requirements and confirmed Q1–Q14, including logical splitting with original-definition linkage and budgeted expansion, exact token admission, compatibility, persistence and benchmark conditions. Replace the literal-only retrieval choice. Keep the read-only Python target and controlled source tools, durable index with incremental refresh, and in-memory question sessions. Feature 008 moves to specs/008-retrieval-augmented-generation; new UC-02 branches use feat/rag-*. Historical planning snapshots and reports refer to their original candidate and cannot certify this revision.

G-PLAN requires fresh automated and independent review of this revision. G-IMPLEMENT remains a separate task/path/tier release. G-LIVE and G-QUALITY still govern real owner/provider and answer-quality acceptance. Durable store compatibility and real local embedding benchmark runs require explicit implementation/test release. Planning and review are authorized; issue publication follows approval of the proposed ticket breakdown and configured paired tracker access.

## 2026-11-14 — T001–T006 controlled implementation release

After the UC-02 planning review, the user explicitly requested implementation of T001–T006 in [`tasks.md`](../tasks.md), with Luna Max implementing and Sol medium reviewing and repairing the batch. G-IMPLEMENT covers those six task scopes at the source and controlled-test tier, including the assigned foundation, question contracts, fixture, budget, and evidence paths.

T007 onward, live owner/provider composition, production defaults, durable storage and restart acceptance, embedding experiments, and real-model quality acceptance require their own releases and evidence. The contributor workflow governs publication and the human merge decision.

## 2026-11-17 — T019, T022 and T020 implementation release

The user requested T019, T020 and T022 and selected the `feat/rag-retrieval-foundation` branch. The selected scope covers pinned dependency and SQLite compatibility checks, the controlled and local embedding adapters, and guarded corpus segmentation. Execute T019, then T022, then T020 in dependency order. The existing Ubuntu CI verifies the SQLite extension in the emitted build. Verify Windows on a Windows checkout.

T021, serving and runtime composition, real embedding quality measurement, production defaults and merge remain separately gated.

## 2026-11-20 — T021 and T023 implementation release

The user explicitly requested implementation of T021 and T023 in the canonical task ledger and selected `feat/rag-persistent-hybrid-retrieval`. Execute T021 before T023, retaining T019, T020 and T022 as prerequisites. The release covers the persistent incremental index, hybrid retrieval, guarded evidence re-admission and scoped coverage receipts under the existing retrieval contract, with disposable local storage and controlled embedding tests.

This release does not authorize successor graph/runtime composition, production defaults, real embedding quality measurement under T026, live-provider experiments or a protected-branch merge. Store restart checks establish only the exercised index behavior, not durable question-session recovery or real-model answer quality. Contributor publication follows the existing paired PR workflow and human merge decision.

## 2026-11-22 — T007–T010 controlled implementation release

The user explicitly requested T007, T008, T009 and T010 and selected `feat/rag-question-model-and-investigation`. Execute these tasks in dependency order with the completed foundation and retrieval tasks as prerequisites. The release covers the question model protocol, deterministic complete-request compilation, supplied host transport/accounting boundaries, sequential investigation graph, typed clarification/stop outcomes and adversarial fixtures at the source/controlled-test tier.

T011 onward, actual live-provider/owner admission, production defaults, real-model quality, embedding experiments and protected-branch merging remain separately gated. Controlled transports and counters establish only exercised protocol behavior. Contributor publication and independent merger/review checks follow the existing workflow.

## 2026-11-26 — T011–T012 controlled implementation release

The user explicitly requested T011–T012 and selected `feat/rag-active-session-followups`. Execute T011 before T012 using the accepted T009/T010 prerequisites. This releases the in-memory session/task lifecycle, bounded deterministic context projection, serialized continuation, guarded source re-admission, explicit same-task drift rebind, repository switching and cancellation/accounting barriers at the source/controlled-test tier.

T013 onward, T024 absence delivery, live-provider/owner composition, production defaults, durable session recovery, embedding/semantic quality experiments and protected-branch merging remain separately gated. The existing contributor workflow governs independent merger acceptance, review and paired publication; controlled session checks do not establish real-model quality or restart recovery.

## 2026-11-27 — Supplied review repairs and continuation bounds

The user requested verification and minimal repairs for five supplied PR findings, explicitly reserving the next CodeRabbit invocation for themselves. Do not invoke the CodeRabbit CLI or request another bot review; publication uses `--skip-review-request`.

Retain the compiler's existing fixed 65,536-byte question-text ceiling. Graph admission checks the complete assembled original-goal/current-turn text, including labels and UTF-8 bytes, against that shared bound before repository or model activity and returns a claim-free `context-limit` on overflow. Constraint and pending-clarification admission uses the configured `maxConversationBytes`, with aggregate mandatory-projection and complete-request token limits still enforced. This aligns existing entry points without selecting new production budget defaults. Binding snapshots, compaction/switch exclusion and re-entrant preparation guards remain within the controlled T011–T012 repair scope; successor/live/restart gates are unchanged.
