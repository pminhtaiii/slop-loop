# UC-02 Reranking & Development Dataset Evaluation Record V2.2 (`question-retrieval-benchmark/2` + `uc02-retrieval-extension-v2-1` + `uc02-retrieval-golden-v1` [Reclassified Development Dataset])

- **Date**: 2026-12-04 (initial 8-config Jina/OFF record: 2026-12-03)
- **Feature**: `specs/008-retrieval-augmented-generation` (`feat/rag-reranking-and-golden-dataset` — Stage 2 cross-encoder reranking with `jina-reranker-v2-base-multilingual` & `bge-reranker-v2-m3`, configurable `Semantic : BM25` fusion weights, `graph.ts` `searchLexical` forwarding repair, and 20-case `uc02-retrieval-golden-v1` dataset)
- **Scope Tier**: Controlled retrieval-stage evaluation with real local quantized ONNX embeddings (`multilingual-e5-small`, `multilingual-e5-base`), local quantized ONNX cross-encoders (`jina-reranker-v2-base-multilingual`, `bge-reranker-v2-m3`), persistent SQLite + `sqlite-vec`, Contentless SQLite FTS5 (`content=''`, `contentless_delete=1`), and external `SE373-Flight-Agent` host checkout; no live LLM calls, scripted model decisions only.
- **Matrix Status**: **All 10 configurations completed** across `3` deterministic repetitions (`258` timed queries per configuration per embedding model). Configs 1–8 (`OFF` & `jina-reranker-v2-base-multilingual`) remain locked in `.agent-work/2026-12-02/rag-reranking-and-golden-dataset/matrix-e5-{small,base}.json`; Configs 9–10 (`75:25` + `bge-reranker-v2-m3`) are recorded in `matrix-bge-e5-{small,base}.json`.

## Dataset Reclassification Notice (`uc02-retrieval-golden-v1` -> Development Dataset)

- **Decision & Rationale (2026-12-04)**: Because none of the `10` evaluated configurations reached the `>= 0.80` `Macro Recall@5` target on `uc02-retrieval-golden-v1` (peaking at `0.7813`, `19/24` gold hits), `uc02-retrieval-golden-v1` is formally reclassified from **Golden Dataset** to **Development Dataset** (`DEVELOPMENT_V1_DATASET_ROLE = 'development'` in [eval/questions/recall-golden-cases.ts](../../../eval/questions/recall-golden-cases.ts)). Using this dataset to diagnose failure cases and tune retrieval hyperparameters without retiring its held-out Golden status would introduce evaluation leakage.
- **Provenance Preservation**: All `20` questions (`16` positive [`24` gold spans] + `4` unanswerable), gold line ranges, strict gates (`RECALL_THRESHOLD = 0.8`, unanswerable refusal, score separation), `inventoryId = 'uc02-retrieval-golden-v1'`, and `inventoryDigest` (`sha256:7175e8f4...` on `e5-small`, `sha256:a2ab12eb...` on `e5-base`) remain **100% unchanged**. Once hyperparameter tuning locks the best configuration on the Development Dataset, a **brand-new independent 20-case Golden Dataset** (`3–5` unanswerable) will be built and measured once with zero subsequent tuning.

## Locked Pre-Measurement Provenance (Configs 1–10)

- **Pre-Measurement Code Lock Commits**:
  - **Configs 1–8 (`OFF` / `Jina v2`)**: `94f82c7811356fca268aec6b3047a068f96b53bc` (artifacts untouched after measurement).
  - **Configs 9–10 (`BGE-Reranker-V2-M3`)**: `0410f9fb83092a3fd89067198c6885ff5263063c` (strictly additive `bge-reranker-v2-m3` support in `src/questions/reranker.ts`; zero changes to Stage 1, fusion weights, `graph.ts`, or Jina code).
- **Locked Benchmark Inventories (`86` cases total per repetition)**:
  - **Benchmark V2 Synthetic Gate (`uc02-retrieval-benchmark-v2`, `36` cases across `small` / `medium` / `large`, Option B gate `>= 0.8` per band + all `5` family gates across `3` reps)**:
    - `multilingual-e5-small`: `sha256:ffeb6b5b761e67cb63aae48029dfa9341cdaf8bd9221dc988ede0e3b38a2f599` (unchanged vs V2/V2.1)
    - `multilingual-e5-base`: `sha256:1b56d2cc4f96dbc989015e88e5d046b38e406fc29ce7cba10df64344fc2ef8f0` (unchanged vs V2/V2.1)
  - **Benchmark V2 Real Diagnostic (`uc02-retrieval-benchmark-v2-flight-agent`, `12` cases, `diagnosticOnly: true`)**:
    - Upstream Source Pin: `https://github.com/quocthai912/SE373-Flight-Agent` @ `eb69398e0c1a3656eb4dbc93545aeba58ca3978f` (`manifestDigest`: `sha256:8450c56acc908c8a8b59c18df3dd39fbed98cfa8058536354072e0227efc3183`, `426` chunks)
    - `multilingual-e5-small`: `sha256:3340b9e83167867672958bd8aeabc38c56188395f7571235fd14d2fd98fd9959`
    - `multilingual-e5-base`: `sha256:c6e86e5c7e7d8fe2792f7643f39c36325295f9ea373e3e60c2cd54f6f3fc1ad3`
  - **Extension V2.1 (`uc02-retrieval-extension-v2-1`, `18` positive cases: `9` synthetic + `9` `SE373-Flight-Agent`)**:
    - `multilingual-e5-small`: `sha256:8283157d5298687ee7878051e67fbfe52de112f240881ceb91ad861c0cd1c570`
    - `multilingual-e5-base`: `sha256:2460fc61bf7543d513e1f47b7cbd02d122827d8a8f8557b10006f6d3e72ba195`
  - **Development Dataset (`uc02-retrieval-golden-v1`, `20` non-overlapping `SE373-Flight-Agent` cases: `16` positive [`24` gold spans] + `4` unanswerable)**:
    - `multilingual-e5-small`: `sha256:7175e8f4233eb2a853b437d755dcc728a33f8ebd0af7bfc6f2d670d07cab5b07`
    - `multilingual-e5-base`: `sha256:a2ab12eb856dd6f2d86245c50e0e3a69c3cc7bfc6261abbcb74f7015fc482489`
- **Pinned Host Model Artifacts**:
  - `multilingual-e5-small` (`384`d, `512` tokens, `118,308,185` B ONNX): `multilingual-e5-small/q8/mean-pooling/1:c62025691c12fb88be5397f8514062929f0da3451b9f57f13bf53d87f2eb1d7a` (profile digest `sha256:9e973646f40b89ae0a8b8df0e626b0de31e7b1c02e9fdbd7f0a455ff2ac58178`)
  - `multilingual-e5-base` (`768`d, `512` tokens, `278,647,662` B ONNX): `multilingual-e5-base/q8/mean-pooling/1:04ada866028c746f8a3da586eb112d265dc3459f1d0ac170d8d236cb3cf94bef` (profile digest `sha256:b24a75c207d7158ae5a43b266efd45732e0e5db5514bfbcd7241d8e988043fa9`)
  - `jina-reranker-v2-base-multilingual` (`1024` tokens, `279,577,152` B ONNX, `rerankTopN: 15`, `sigmoid(logit)` within each of the 5 lanes): `5f99a201c4da9b964ea8cb808a6fbbfd55039f80456d90c4abfa8568856fddd4`
  - `bge-reranker-v2-m3` (`1024` tokens, `570,727,094` B ONNX, `tokenizer.json`: `17,082,900` B, `tokenizer_config.json`: `1,203` B, `rerankTopN: 15`, `sigmoid(logit)` within each of the 5 lanes): `7237ee6e1e656bdf3a937259d3e60ff5e781f84e02a7c925e37e9dc47063dcdf`

## 10-Configuration Quality & Latency Matrix (3 Repetitions)

All `10` configurations were `100%` deterministic across repetitions `1`, `2`, and `3` for all recall scores and `unanswerablePassCount` (`det=true`).

| # | Embedding | Fusion (`Sem:BM25`) | Reranker | `effectiveConfigDigest` | V2 Syn (`sm / md / lg` \| `acc`) | V2 Real (`Hits/18`) | Ext V2.1 (`Syn / Real`) | Dev Pos (`Hits/24`) | Unans | Top-1 Gap | Lat `p50` / `p95` (`CE p50`) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `e5-small` | `75:25` | OFF | `sha256:c99f46f...` | `0.8833` (`0.95/0.75/0.95` \| `false`) | `0.6000` (`10/18`) | `0.9444` (`1.00/0.8889`) | `0.6875` | `4/4` | `0.0425` | `105.59` / `189.52 ms` (`0`) |
| 2 | `e5-small` | `70:30` | OFF | `sha256:f0f8e7f...` | `0.8833` (`0.95/0.75/0.95` \| `false`) | `0.6000` (`10/18`) | `0.9444` (`1.00/0.8889`) | `0.6563` | `4/4` | `0.0433` | `102.58` / `184.32 ms` (`0`) |
| 3 | `e5-small` | `75:25` | **Jina v2** | `sha256:b81d4df...` | **`0.9500`** (`0.95/0.95/0.95` \| **`true`**) | **`0.7333`** (`12/18`) | `0.8889` (`1.00/0.7778`) | **`0.7813`** | `4/4` | `0.5179` | `722.70` / `1034.18 ms` (`602.61`) |
| 4 | `e5-small` | `70:30` | **Jina v2** | `sha256:db3c2ec...` | **`0.9500`** (`0.95/0.95/0.95` \| **`true`**) | **`0.7333`** (`12/18`) | `0.8889` (`1.00/0.7778`) | **`0.7813`** | `4/4` | `0.5179` | `762.54` / `1178.25 ms` (`620.54`) |
| 5 | `e5-base` | `75:25` | OFF | `sha256:2908f4e...` | `0.9167` (`0.95/0.85/0.95` \| `false`) | **`0.7333`** (`12/18`) | `0.9444` (`1.00/0.8889`) | `0.7188` | `4/4` | `0.0431` | `151.18` / `284.30 ms` (`0`) |
| 6 | `e5-base` | `70:30` | OFF | `sha256:f37ac8a...` | `0.9167` (`0.95/0.85/0.95` \| `false`) | **`0.7333`** (`12/18`) | `0.9444` (`1.00/0.8889`) | `0.6875` | `4/4` | `0.0427` | `151.47` / `276.83 ms` (`0`) |
| 7 | `e5-base` | `75:25` | **Jina v2** | `sha256:64a5bfe...` | **`0.9500`** (`0.95/0.95/0.95` \| **`true`**) | **`0.7333`** (`12/18`) | `0.8889` (`1.00/0.7778`) | **`0.7813`** | `4/4` | `0.5179` | `876.02` / `1291.01 ms` (`698.35`) |
| 8 | `e5-base` | `70:30` | **Jina v2** | `sha256:42c4228...` | **`0.9500`** (`0.95/0.95/0.95` \| **`true`**) | **`0.7333`** (`12/18`) | `0.8889` (`1.00/0.7778`) | **`0.7813`** | `4/4` | `0.5179` | `871.77` / `1282.10 ms` (`693.63`) |
| 9 | `e5-small` | `75:25` | **BGE-M3** | `sha256:eaf77e8...` | **`0.9500`** (`0.95/0.95/0.95` \| **`true`**) | `0.7000` (`11/18`)* | **`0.9444`** (`1.00/0.8889`) | **`0.7813`** | `4/4` | `0.5290` | `1379.67` / `2009.06 ms` (`1233.99`) |
| 10 | `e5-base` | `75:25` | **BGE-M3** | `sha256:a637056...` | **`0.9500`** (`0.95/0.95/0.95` \| **`true`**) | `0.7000` (`11/18`) | **`0.9444`** (`1.00/0.8889`) | **`0.7813`** | `4/4` | `0.5295` | `1707.13` / `2487.03 ms` (`1501.25`) |

> \* **Note on Config 9 (`e5-small` + `BGE-M3`)**: In repetition `1` on `V2 Real`, absence case `v2-real-absent-01` failed with `reasonCode = 'budget-or-safety-failed'` (`rankedCount: 0`, `generationId: null`), whereas repetitions `2` and `3` passed (`verified`, `rankedCount: 5`). Under `e5-base` + `BGE-M3` (Config 10), `v2-real-absent-01` passed all `3` repetitions.
>
> **Summary of Jina vs BGE Trade-off at `topN = 15`**: `BGE-M3` matches Jina on `V2 Synthetic` (`0.9500 accepted`) and `Dev Pos` (`0.7813`), and recovers `ext-real-path-01` (`Ext V2.1`: `0.9444` vs `0.8889`), **but** regresses `v2-real-flow-02` (`1.0 -> 0.6667`, pushing `V2 Real` `0.7333 -> 0.7000`), costs **~`1.9x–2.0x` higher query latency** (`1,379.67 / 1,707.13 ms` p50 vs `722.70 / 876.02 ms`, `max = 2,844.08 ms`), and pushes `e5-base` process peak RSS to **`3,270.01 MB`** (vs `2,109.19 MB` for Jina).

## Development Dataset (`uc02-retrieval-golden-v1`) Detailed Breakdown

- **Threshold & Refresh**: Target `recallThreshold = 0.8` was not met by any of Configs 1–10 (all `6` reranked configs tie at **`0.7813`**, short by `0.0187`); `refreshVerified = true` across all `10` configs (`post-edit-refresh` scored `1/2` = `0.50`, with `gold-edit-02` missed in all configs).
- **Group, Language & Style Breakdown**:

| Config Group | `exact-symbol-path` (`3`) | `cross-file-flow` (`4`) | `config-arch-docs` (`4`) | `lexical-bm25-purpose` (`3`) | `post-edit` (`2`) | `EN` / `VI` | `identifier` / `paraphrase` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `e5-small` `75:25` OFF | `1.00` (`3/3`) | `0.625` (`6/9`) | `0.75` (`4/6`) | `0.50` (`2/4`) | `0.50` (`1/2`) | `0.6875` / `0.6875` | `0.80` / `0.6364` |
| `e5-small` `70:30` OFF | `1.00` (`3/3`) | `0.625` (`6/9`) | `0.75` (`4/6`) | `0.3333` (`1/4`) | `0.50` (`1/2`) | `0.6875` / `0.6250` | `0.80` / `0.5909` |
| `e5-base` `75:25` OFF | `1.00` (`3/3`) | `0.625` (`6/9`) | `0.875` (`5/6`) | `0.50` (`2/4`) | `0.50` (`1/2`) | `0.7500` / `0.6875` | `0.80` / `0.6818` |
| `e5-base` `70:30` OFF | `1.00` (`3/3`) | `0.625` (`6/9`) | `0.75` (`4/6`) | `0.50` (`2/4`) | `0.50` (`1/2`) | `0.6875` / `0.6875` | `0.80` / `0.6364` |
| **Configs 3, 4, 7, 8 (Jina ON)** | **`1.00` (`3/3`)** | `0.625` (`6/9`) | **`1.00` (`6/6`)** | **`0.6667` (`3/4`)** | `0.50` (`1/2`) | **`0.8125` / `0.7500`** | **`0.80` / `0.7727`** |
| **Configs 9, 10 (BGE-M3 ON)** | **`1.00` (`3/3`)** | `0.625` (`6/9`) | **`1.00` (`6/6`)** | **`0.6667` (`3/4`)** | `0.50` (`1/2`) | **`0.8125` / `0.7500`** | **`0.80` / `0.7727`** |

- **Positive vs Unanswerable Top-1 Score Separation (`4/4` unanswerable refusal across all `10` configs)**:
  - **Rerank OFF (Configs 1, 2, 5, 6)**: `positiveMin` (`0.8121–0.8384`) **overlaps** with `unanswerableMax` (`0.8263–0.8811`), leaving `meanGap = 0.0425–0.0433`.
  - **Jina v2 ON (Configs 3, 4, 7, 8)**: Zero overlap — `positiveMean = 0.5959`, `positiveMin = 0.2531` vs `unanswerableMean = 0.0780`, `unanswerableMax = 0.1486` (`meanGap = 0.5179`).
  - **BGE-M3 ON (Configs 9, 10)**: Sharper logit suppression on unanswerables (`unanswerableMax = 0.0063`, `unanswerableMean = 0.0024–0.0025`, `meanGap = 0.5290–0.5295`), **but** `gold-edit-02` scored `0.0023` under Config 9 (`< 0.0063` overlap) and `0.0121` under Config 10 (both misses).

## Latency, Memory & SQLite Storage Usage (Configs 1–10)

- **Process Peak Memory & Query Latency (`count = 258` turns per config across 3 reps)**:
  - `e5-small` Jina/OFF matrix run: `peakRssMb = 2,573.33 MB`, `peakHeapUsedMb = 1,501.20 MB`.
  - `e5-base` Jina/OFF matrix run: `peakRssMb = 2,109.19 MB`, `peakHeapUsedMb = 538.76 MB`.
  - `e5-small` BGE-M3 run (Config 9): `peakRssMb = 2,635.03 MB`, `peakHeapUsedMb = 1,020.75 MB`; latency `mean = 1,299.53 ms`, `p50 = 1,379.67 ms` (Stage 1 `126.50 ms`, Stage 2 `1,233.99 ms`), `p95 = 2,009.06 ms`, `max = 2,373.63 ms`.
  - `e5-base` BGE-M3 run (Config 10): **`peakRssMb = 3,270.01 MB`**, `peakHeapUsedMb = 1,375.07 MB`; latency `mean = 1,662.03 ms`, `p50 = 1,707.13 ms` (Stage 1 `187.49 ms`, Stage 2 `1,501.25 ms`), `p95 = 2,487.03 ms`, `max = 2,844.08 ms`.
- **Index Sync, Restart & SQLite Footprint** (`v1RestartVectorWrites = 0` on all `5` tracks across all runs):

| Track (`Chunks`) | `e5-small` Cold v1 / Refresh v2 (Jina run \| BGE run) | `e5-small` DB Size | `e5-base` Cold v1 / Refresh v2 (Jina run \| BGE run) | `e5-base` DB Size |
| --- | --- | --- | --- | --- |
| `synthetic-small` (`48`) | `2,956 / 1,354 ms` \| `3,499 / 1,529 ms` | `1,011,712` B (~0.96 MiB) | `3,058 / 752 ms` \| `3,082 / 733 ms` | `1,802,240` B (~1.72 MiB) |
| `synthetic-medium` (`285`) | `18,589 / 1,596 ms` \| `17,545 / 1,360 ms` | `5,578,752` B (~5.32 MiB) | `21,484 / 814 ms` \| `22,274 / 852 ms` | `10,223,616` B (~9.75 MiB) |
| `synthetic-large` (`886`) | `45,197 / 1,549 ms` \| `42,904 / 1,529 ms` | `17,203,200` B (~16.41 MiB) | `63,519 / 872 ms` \| `62,487 / 924 ms` | `31,625,216` B (~30.16 MiB) |
| `SE373-Flight-Agent` (`426`) | `11,151 / 240 ms` \| `11,263 / 234 ms` | `8,138,752` B (~7.76 MiB) | `16,018 / 312 ms` \| `15,690 / 336 ms` | `15,114,240` B (~14.41 MiB) |
| `extension-synthetic` (`89`) | `1,776 ms` \| `1,807 ms` | `1,789,952` B (~1.71 MiB) | `2,547 ms` \| `2,657 ms` | `3,248,128` B (~3.10 MiB) |

## Quantitative Failure Root-Cause Analysis (Stage 1 vs Stage 2 & 5-Lane Impact)

To avoid speculative tuning, a read-only diagnostic pass was executed over `SE373-Flight-Agent` (`426` v1 chunks, `420` v2 chunks) inspecting exact Stage 1 candidate ranks (`topK = all`, `75:25` fusion), Top `15/20/25/30` membership, Stage 2 ranks (with and without 5-lane priority / deduplication), and Pure Cosine vs `75:25` Linear Fusion vs `RRF(k=60)` on every real-repo case that missed in any of Configs 1–10.

### Pre-Rerank (`75:25`) vs Post-Rerank (`Jina` & `BGE`) Rank Table

| Case ID | Gold Span | Stage 1 Rank (`e5-small` \| `e5-base`, Lane) | In Top 15? | Jina Rank (`n=15` -> `n=20/25/30`) | BGE Rank (`n=15` -> `n=20/25/30`) | Primary Root Cause |
| --- | --- | --- | --- | --- | --- | --- |
| `gold-lex-03` | `evaluate.py:535-573` | **`null`** (`546-573` `@r1`, `535-545` `@r2`, `exact-simple`) | **No chunk** | `null` | `null` | **Chunk split** (`JSON.stringify` token budget pushed 39-line fn `> 512` tok) |
| `gold-flow-02` | `plan_execute_agent.py:88-136` + `138-152` | Span 1: **`null`** (split `88-125` `@r36`/`r16` + `126-153` `@r132`/`r143`); Span 2: `r132` \| `r129` (`semantic`) | No | `null, null` | `null, null` | **Chunk split** + **VI→EN semantic gap** |
| `gold-edit-02` | `refund.py:3-5` | `r313` \| `r161` (`semantic`; Pure Cos: `r311` \| `r37`) | No | `null` | `null` | **Linear BM25 `-25%` penalty** on English code (`hasBm25=false`) + VI→EN |
| `gold-flow-01` | `failure_modes.py:26-46` + `react_agent.py:113-138` | Span 1: `r33` \| `r19` (Pure Cos: **`r9` \| `r4`**); Span 2: `r2` \| `r1` (`semantic`) | Span 1 No; Span 2 Yes | `null, r1` (`e5-small`); `n=20`: `r14, r1` (`e5-base`) | `null, r1` (`e5-small`); `n=20`: `r14, r1` (`e5-base`) | **Linear BM25 `-25%` penalty** (`RRF` puts Span 1 at `r18` \| **`r11`**) |
| `v2-real-config-02` | `README.md:151-170` | `r73` \| `r76` (`semantic`; Pure Cos: `r72` \| `r74`) | No | `null` | `null` | Multi-topic VI query vs Markdown split (`## 6` + `## 8` isolated) |
| `v2-real-flow-01` | `hybrid_agent.py:76-104`, `harness.py:85-97`, `harness.py:99-119` | `r12, r11, r14` \| `r13, r5, r12` (**all 3 in `exact-simple`!**) | **Yes (3/3)** | `r3, r12, r13` (`1/3`) | `r5, r11, r10` (`1/3`) | **`20` `exact-simple` slots** (`hybrid_agent.py` fills top 5; `cap=2` lifts to `2/3`) |
| `v2-real-flow-02` | `main.py:44-67`, `harness.py:22-29`, `plan_execute:58-65` | `r1 (exact-sym-path), r3, r2` \| `r1, r2, r3` | **Yes (3/3)** | **`r1, r5, r2` (`3/3`)** | `r1, r7/8, r2` (`2/3` miss) | **BGE Stage 2 overwrite** demoted `harness.py` (`r2/r3 -> r7/r8`) inside `exact-simple` |
| `ext-real-path-01` | `hybrid_agent.py:56-75` | `r4` \| `r2` (`exact-path`, `22` path chunks) | **Yes** | **`r13`** (`n>=20: r16/r18` miss!) | `r5` \| `r4` at `n=15`, **drops to `r6`** at `n>=20`! | **Jina demotion inside `exact-path`** + duplicate `(path, lines)` chunks |
| `ext-real-bm25-03` | `main.py:24-41` | `r18` \| `r24` (`semantic`; Pure Cos: `r46` \| `r84`) | No (top 25) | **`r4`** at `n>=20` (`small`) / `n>=25` (`base`) | `r14` (still misses at `n<=30`) | **Cut off by `topN = 15`** (Stage 1 ranked `r18`/`r24`; Jina puts it `r4` if included) |
| `gold-doc-02` / `gold-lex-02` | `report.md:468-484` / `tools.py:76-79,82-85` | `r8, r12` / `r13, r5` (`small`); `r4, r10` / `r9, r4` (`base`) | **Yes** | `r1, r2` / `r3, r1` (`2/2`) | `r1, r4` / `r5, r3` (`2/2` at `n=15`, drops `r6` on `gold-lex-02` at `n>=20`) | Rescued by `topN=15`; BGE degrades at `n>=20` due to extra distractors |

### Four Verified Structural Root Causes

1. **Chunk-Splitting Caused by `JSON.stringify` Token Overhead (Non-Recoverable by Reranking)**:
   - `buildQuestionChunks` ([src/questions/chunks.ts:241-243](../../../src/questions/chunks.ts#L241-L243)) validates the `512`-token embedding ceiling on `JSON.stringify({ path, startLine, endLine, symbol, excerpt })` rather than compact text. JSON punctuation/keys consume ~`45–49` tokens per chunk (even 1-byte lines `533-534` and `574-575` of `evaluate.py` measured `49` tokens).
   - As a result, `evaluation/evaluate.py:summarize_runs` (`39` lines `535-573`, `1,523` B total) exceeds `512` tokens as JSON and is split into `535-545` (`173` tok) and `546-573` (`468` tok); `flight_agent/plan_execute_agent.py` method span `88-136` is similarly split across `88-125` and `126-153`. Because `eval/questions/recall-validation.ts` requires a single Top-5 chunk to span `[startLine, endLine]`, **`gold-lex-03` and `gold-flow-02` span 1 have `exactContainRank = null`** in the index itself — no `rerankTopN` value can retrieve an unindexed containing span.
2. **Duplicate Identical `(path, startLine, endLine)` Chunks (`12` Pairs in `426` V1 Chunks)**:
   - When a Python class slice (`ReActFlightAgent` `185-220`, `HybridFlightAgent.run` `318-325`, `models.py` `48-64`) aligns with a method range, `chunks.ts` emits two chunks with identical lines/text (differing only in `definitionId`). In Top-5 outputs this wastes limited slots (observed in `ext-real-path-01` under Jina `318-325` x2 and `gold-flow-01` `185-220` x2).
3. **Linear `0.75 * cosine + 0.25 * normBM25` Penalty on Cross-Lingual VI→EN & Low-BM25 Code Spans**:
   - In `src/questions/retrieval-ranking.ts:119-120`, whenever `lexicalMatches.size > 0` (`139–188` hits across Vietnamese/English queries because English prose/comments match generic tokens), any chunk with `hasBm25 === false` gets multiplied by `0.75` (`score = 0.75 * cosine`), losing `25%` of its score relative to BM25-matching `report/report.md` chunks.
   - Measured impact on **`gold-edit-02`** (`e5-base`): Pure Cosine placed `flight_agent/refund.py:3-5` at **`rank 37` (`0.7814`)**, whereas `75:25` fusion dropped it to **`rank 161` (`0.5860`)** (`hasBm25 = false`). On **`gold-flow-01`** Span 1 (`failure_modes.py:26-46`): Pure Cosine placed it in Top 10 on **both** models (`rank 9` on `e5-small`, **`rank 4`** on `e5-base`), while `75:25` fusion pushed it out of Top 15 to **`rank 33`** (`e5-small`) and **`rank 19`** (`e5-base`). Reciprocal Rank Fusion (`RRF(k=60)`) keeps `gold-flow-01` Span 1 inside Top 11 on `e5-base` (`r11`, Span 2 at `r7`).
4. **Limits of Increasing `rerankTopN` (`15 -> 20/25/30`) & Impact of 5-Lane Priority / Stage 2 Score Overwrite**:
   - **Why simply raising `topN` is not enough**: Under Jina, raising `topN` from `15` to `20/25/30` keeps Dev Dataset **unchanged at `0.7813`** (only rescuing `ext-real-bm25-03` at `n=20/25`). Worse, under BGE, raising `topN` to `20/25/30` **causes new regressions** (`ext-real-path-01`: `1/1 -> 0/1`, `gold-lex-02` `e5-base`: `2/2 -> 1/2`) while increasing CE latency up to `2x`.
   - **5-Lane Priority**: Disabling 5-lane priority (`noLane`) hurts `V2 Real` (`v2-real-flow-02` drops `3/3 -> 2/3`; `v2-real-flow-01` drops `1/3 -> 0/3`). However, inside non-semantic exact lanes (`20–35` chunks in `exact-simple`/`exact-path`), two issues occur:
     1. **Overwriting Stage 1 score with raw CE score** ignores symbol/exact-path signal, causing Jina to demote `ext-real-path-01` (`Stage 1 r2/r4 -> r13`) and BGE to demote `v2-real-flow-02` (`Stage 1 r2/r3 -> r7/r8`).
     2. **Same-file lane flooding**: In `v2-real-flow-01`, `hybrid_agent.py` and `harness.py` are all in `exact-simple` Top-15, yet `hybrid_agent.py` fills multiple Top-5 slots; capping identical spans + per-file diversity (`cap=2` inside a lane) lifts `v2-real-flow-01` from `1/3` to `2/3` on both Jina and BGE (note hard `cap=2` would drop `gold-doc-02`/`gold-lex-02` under BGE at `n=25` if applied blindly, so soft diversity or rerank-before-cap is needed).

## Proposed Optimization Options (For User Approval Before Step 4 Tuning)

Based strictly on the diagnostic findings above, we propose **4 targeted optimization levers** for Step 4 tuning on the Development Dataset (no default config locked until approved and verified):

| Proposal | Mechanism | Expected Gain (Grounded) | Risks / Trade-offs | Recommendation |
| --- | --- | --- | --- | --- |
| **P1: Compact `embeddingInput` + Identical-Span Dedup** | Format passage `embeddingInput` as compact key-value text (saving ~`30–45` JSON overhead tokens per chunk) so `< 50`-line functions like `summarize_runs` (`evaluate.py:535-573`) stay in 1 chunk; deduplicate identical `(path, startLine, endLine)` Stage 1 spans before Top-N slicing. | Fixes `gold-lex-03` (`1.0` vs `0`) directly (`+0.0625` Dev Recall@5 alone -> `0.8438`!) and eliminates duplicate slots in `ext-real-path-01` / `gold-flow-01`. | Changes `embeddingInput` format, requiring SQLite re-index / clean index generation digest bump. | **Khuyến nghị (Ưu tiên 1)** |
| **P2: Stage 1 Candidate Pool (`RRF` or Dual-Pool + `rerankTopN` in `{15, 20, 25}`)** | Replace or combine BM25-penalizing `0.75*cos + 0.25*bm25` inside `semantic` lane using **RRF** (or reserve slots from Pure Cosine + Hybrid Fusion when building Stage 1 `topN`), then tune `rerankTopN` across `{15, 20, 25}`. | Rescues cross-lingual `gold-flow-01` Span 1 (`e5-base` Pure Cosine `r4` -> `RRF r11`), `ext-real-bm25-03` (`Jina n=20/25`), and prevents `-25%` drop on `gold-edit-02` (`r37 -> r161`). | Pure RRF drops linear cosine magnitude until Stage 2 scores it (acceptable because Stage 2 always rescores `topN`); `topN=20/25` adds `~200–400 ms` CPU CE latency on `Jina`. | **Khuyến nghị (Ưu tiên 2)** |
| **P3: Preserve 5-Lane Priority + Blend Exact-Lane Scores & Soft Diversity** | Keep the 5-lane hierarchy intact; inside exact lanes (`exact-simple`, `exact-path`), blend `Stage 1` + `Stage 2 CE` (`alpha * ce + (1 - alpha) * stage1`) instead of 100% overwriting Stage 1, plus soft per-file slot penalty after the 2nd chunk from the same file. | Prevents Stage 2 regression on `ext-real-path-01` (`Stage 1 r2/r4 -> r13`) and `v2-real-flow-02` (`r2/r3 -> r7/r8`), and helps `v2-real-flow-01` (`harness.py` alongside `hybrid_agent.py`). | Adds 1–2 blending/diversity hyperparameters to validate across V2 Synthetic, V2 Real, Extension V2.1, and Dev Dataset to ensure zero single-file regression. | **Khuyến nghị (Ưu tiên 3)** |
| **P4: Reranker Base Model During Tuning** | Run Step 4 hyperparameter tuning primarily with **`jina-reranker-v2-base-multilingual`** (plus optional verification on `bge-reranker-v2-m3` only for top candidate). | Jina is **`~1.9x` faster** (`722–876 ms` vs `1,379–1,707 ms` p50), uses **`~1.16 GB` less RSS** on `e5-base` (`2.11 GB` vs `3.27 GB`), already leads `V2 Real` (`0.7333` vs `0.7000`), and maintains clean `0.2531 > 0.1486` positive/unanswerable separation. | Slight `Ext V2.1` penalty (`0.8889` vs `0.9444`) if `ext-real-path-01` exact-lane demotion is not fixed by P3. | **Khuyến nghị chọn Jina làm trục tuning** |

## Ablation Study — Stage A (+P1: Compact `embeddingInput` + Identical-Span Deduplication)

- **Pre-Measurement Code Lock Commit**: `0a495f0bb033bc04235ca4c38c920ddda3f7ddd9` (`2026-12-04`, isolated **P1 only**: `src/questions/embedding-passage.ts`, `src/questions/chunks.ts`, `src/questions/retrieval-ranking.ts`, `eval/questions/recall-validation.ts`; no P2 RRF/topN or P3 blending changes active; results saved to `.agent-work/2026-12-02/rag-reranking-and-golden-dataset/ablation-p1-e5-{small,base}.json`).
- **Baseline Reference**: Configs 3 & 7 (`75:25` + `jina-reranker-v2-base-multilingual` at `rerankTopN = 15`, `3` deterministic repetitions).

### Baseline (`75-25-on` Jina) vs `+P1` Comparison (`3` Repetitions)

| Model + Variant | `SE373-Flight-Agent` Chunks (Sync / DB) | V2 Syn (`acc`) | V2 Real (`Hits/18`) | Ext V2.1 (`Syn / Real`) | Dev Pos (`met`) | Unans | Top-1 Gap (`PosMin / UnansMax`) | Lat `p50` / `p95` (`CE p50`) | Peak RSS |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `e5-small` Baseline | `426` (`11,151 ms` / `8.14 MB`) | `0.9500` (`true`) | **`0.7333`** (`12/18`) | `0.8889` (`1.00/0.7778`) | `0.7813` (`false`) | `4/4` | `0.5179` (`0.2531 / 0.1486`) | **`722.70` / `1,034.18 ms`** (`602.61`) | `2,573.33 MB` |
| `e5-small` **`+P1`** | **`381`** (`8,899 ms` / `7.30 MB`) | `0.9500` (`true`) | `0.7000` (`11/18`) | `0.8889` (`1.00/0.7778`) | **`0.8438`** (**`true`**) | `4/4` | **`0.5374`** (`0.2531 / 0.1017`) | `1,066.47` / `1,478.21 ms` (`905.46`) | **`1,938.00 MB`** |
| `e5-base` Baseline | `426` (`16,018 ms` / `15.11 MB`) | `0.9500` (`true`) | **`0.7333`** (`12/18`) | `0.8889` (`1.00/0.7778`) | `0.7813` (`false`) | `4/4` | `0.5179` (`0.2531 / 0.1486`) | **`876.02` / `1,291.01 ms`** (`698.35`) | **`2,109.19 MB`** |
| `e5-base` **`+P1`** | **`381`** (`11,118 ms` / `13.53 MB`) | `0.9500` (`true`) | `0.7000` (`11/18`) | `0.8889` (`1.00/0.7778`) | **`0.8750`** (**`true`**) | `4/4` | **`0.5371`** (`0.2531 / 0.1017`) | `1,298.24` / `1,775.11 ms` (`1,062.87`) | `2,966.69 MB` |

### Key Isolated P1 Findings

1. **Both models immediately cross `>= 0.80` on Development Dataset (`met: true`)**:
   - `e5-small + P1`: `0.7813 ->` **`0.8438`** (`+0.0625`), rescuing `gold-lex-03` (`evaluation/evaluate.py:535-573`, `0 -> 1.0`, lifting `lexical-bm25-file-purpose` to `4/4 = 1.0` and `EN` to `0.9375`, `identifier` to `1.0`). Remaining misses: `gold-flow-01 = 0.5`, `gold-flow-02 = 0`, `gold-edit-02 = 0`.
   - `e5-base + P1`: `0.7813 ->` **`0.8750`** (`+0.0938`), rescuing both `gold-lex-03` (`0 -> 1.0`) and `gold-flow-02` Span 1 (`plan_execute_agent.py:88-136`, `0 -> 0.5`, lifting `cross-file-flow` `6/9 -> 7/9` [`0.75`] and `VI` `0.75 -> 0.8125`). Remaining misses: `gold-flow-01 = 0.5`, `gold-flow-02 = 0.5`, `gold-edit-02 = 0`.
   - Top-1 score gap improved on both models (`0.5179 -> 0.5374 / 0.5371`, lowering `unanswerableMax` from `0.1486` to `0.1017`).
2. **Faster indexing & smaller SQLite footprint**: Compact passage formatting merged over-split code/test spans (`426 -> 381` chunks on `SE373-Flight-Agent`, `-10.6%`), cutting cold index sync by **`20.2%`** (`e5-small`: `11,151 -> 8,899 ms`) and **`30.6%`** (`e5-base`: `16,018 -> 11,118 ms`) and shrinking DB size by ~`10%`.
3. **Observed trade-offs requiring Stage B (P2) & Stage C (P3)**:
   - **`V2 Real` shifted `-0.0333` (`0.7333 -> 0.7000`, `v2-real-flow-02: 1.0 -> 0.6667`)**: With fewer splits, larger unsplit blocks in `flight_agent/plan_execute_agent.py` (`55-87`, `263-312`, `195-216`) occupied `3` of the top `5` `exact-simple` slots, pushing out `flight_agent/harness.py:19-37` (`__init__`). This confirms the need for **P3** (exact-lane Stage 1+2 score blending and soft per-file diversity).
   - **Stage 2 CE latency increased `+300–365 ms` p50 (`602 -> 905 ms` / `698 -> 1,063 ms`)**: Fewer split chunks mean longer average token length per candidate fed to Jina ONNX.
   - `gold-flow-01` Span 1 (`failure_modes.py`), `gold-edit-02` (`refund.py`), `v2-real-config-02`, and `ext-real-bm25-03` remain unaddressed until **P2 (RRF + `topN` sweep `{15, 20, 25, 30, 35, 40}`)**.

## Ablation Study — Stage B (+P2: RRF Fusion & `rerankTopN` Sweep `{15, 20, 25, 30, 35, 40}`)

- **Pre-Measurement Code Lock Commit**: `7018da6ce442864fc6e519a83f4afb602ded6550` (`2026-12-04`):
  - Added opt-in semantic-lane Reciprocal Rank Fusion (`fusionMode: 'rrf'`, `rrfK = 60`, weights `0.75 / 0.25` via `validateFusionMode` / `validateRrfK`) in `src/questions/retrieval-ranking.ts`, raised `MAX_RERANK_TOP_N` from `30` to `40` in `src/questions/retrieval-rerank.ts`, and plumbed `fusionMode` + `rrfK` across retrieval/graph types with defaults unchanged (`fusionMode: 'linear'`, `rerankTopN: 15`, `208/208` unit tests passing in both TS and built `dist/`).
- **Artifacts**:
  - 6-point 1-rep sweep per model: `.agent-work/2026-12-02/rag-reranking-and-golden-dataset/ablation-p2-sweep-e5-{small,base}.json` (`peakRssMb = 1,984.75 MB` for `e5-small`, `2,430.63 MB` for `e5-base`). Note: in 1-rep runs `syntheticEvaluation.accepted` reports `false` solely because `completeRepetitions = false` (`--reps 1 < 3`), while `allBandsPassed = true` and `macroRecallAt5 = 0.9500` across `small`, `medium`, and `large`.
  - 3-rep Option-B confirmation on each model's strongest Stage B point: `.agent-work/2026-12-02/rag-reranking-and-golden-dataset/ablation-p2-best-e5-{small,base}.json` (`rrf-top20` for `e5-small`, `rrf-top15` for `e5-base`).

### 1-Rep `rrf` + `rerankTopN` Sweep (`15 -> 40`) vs `+P1` (`linear`, `top15`)

| Model | Variant | V2 Syn (`allBands` / `acc`) | V2 Real (`Hits/18`) | Ext V2.1 (`Syn / Real`) | Dev Pos (`met`) | Unans | Top-1 Gap (`PosMin / UnansMax`) | Lat `p50` / `p95` (`CE p50`) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `e5-small` | `+P1` (`linear`, `top15`, 3-rep) | `0.9500` (`true / true`) | `0.7000` (`11/18`) | `0.8889` (`1.00 / 0.78`) | **`0.8438`** (`true`) | `4/4` | **`0.5374`** (`0.2531 / 0.1017`) | `1,066.47 / 1,478.21 ms` (`905.46`) |
| `e5-small` | `rrf-top15` (1-rep) | `0.9500` (`true / false*`) | `0.7000` (`11/18`) | `0.8889` (`1.00 / 0.78`) | `0.7500` (`false`) | `4/4` | `0.5294` (`0.1041 / 0.1017`) | **`1,061.13 / 1,444.77 ms`** (`872.27`) |
| `e5-small` | `rrf-top20` (1-rep) | `0.9500` (`true / false*`) | `0.7000` (`11/18`) | `0.8889` (`1.00 / 0.78`) | `0.8125` (`true`) | `4/4` | `0.5310` (`0.1295 / 0.1017`) | `1,330.96 / 1,867.88 ms` (`1,161.70`) |
| `e5-small` | `rrf-top25` (1-rep) | `0.9500` (`true / false*`) | `0.7000` (`11/18`) | `0.8889` (`1.00 / 0.78`) | `0.8125` (`true`) | `4/4` | `0.5284` (`0.1295 / 0.1017`) | `1,703.09 / 2,493.07 ms` (`1,494.55`) |
| `e5-small` | `rrf-top30` (1-rep) | `0.9500` (`true / false*`) | `0.7000` (`11/18`) | `0.8889` (`1.00 / 0.78`) | `0.8125` (`true`) | `4/4` | `0.5284` (`0.1295 / 0.1017`) | `2,093.35 / 3,027.79 ms` (`1,907.20`) |
| `e5-small` | `rrf-top35` (1-rep) | `0.9500` (`true / false*`) | `0.7000` (`11/18`) | `0.8889` (`1.00 / 0.78`) | `0.8125` (`true`) | `4/4` | `0.5325` (`0.1963 / 0.1017`) | `2,433.29 / 3,369.78 ms` (`2,263.62`) |
| `e5-small` | `rrf-top40` (1-rep) | `0.9500` (`true / false*`) | `0.7000` (`11/18`) | **`0.9444`** (`1.00 / 0.89`) | `0.8125` (`true`) | `4/4` | `0.5325` (`0.1963 / 0.1017`) | `2,808.25 / 3,728.80 ms` (`2,623.89`) |
| `e5-base` | `+P1` (`linear`, `top15`, 3-rep) | `0.9500` (`true / true`) | `0.7000` (`11/18`) | `0.8889` (`1.00 / 0.78`) | **`0.8750`** (`true`) | `4/4` | `0.5371` (`0.2531 / 0.1017`) | **`1,298.24 / 1,775.11 ms`** (`1,062.87`) |
| `e5-base` | `rrf-top15` (1-rep) | `0.9500` (`true / false*`) | `0.7000` (`11/18`) | `0.8889` (`1.00 / 0.78`) | **`0.8750`** (`true`) | `4/4` | `0.5422` (`0.2531 / 0.1017`) | `1,326.19 / 1,814.21 ms` (`1,099.61`) |
| `e5-base` | `rrf-top20` (1-rep) | `0.9500` (`true / false*`) | `0.7000` (`11/18`) | `0.8889` (`1.00 / 0.78`) | `0.8438` (`true`) | `4/4` | **`0.5442`** (`0.2531 / 0.1017`) | `1,563.41 / 2,098.85 ms` (`1,388.88`) |
| `e5-base` | `rrf-top25` (1-rep) | `0.9500` (`true / false*`) | `0.7000` (`11/18`) | `0.8889` (`1.00 / 0.78`) | `0.8438` (`true`) | `4/4` | `0.5407` (`0.2531 / 0.1017`) | `1,942.28 / 2,563.40 ms` (`1,756.24`) |
| `e5-base` | `rrf-top30` (1-rep) | `0.9500` (`true / false*`) | `0.7000` (`11/18`) | `0.8889` (`1.00 / 0.78`) | `0.8438` (`true`) | `4/4` | `0.5381` (`0.2531 / 0.1017`) | `2,256.74 / 2,928.73 ms` (`2,057.22`) |
| `e5-base` | `rrf-top35` (1-rep) | `0.9500` (`true / false*`) | `0.7000` (`11/18`) | `0.8889` (`1.00 / 0.78`) | `0.8438` (`true`) | `4/4` | `0.5381` (`0.2531 / 0.1017`) | `2,623.99 / 3,369.14 ms` (`2,413.84`) |
| `e5-base` | `rrf-top40` (1-rep) | `0.9500` (`true / false*`) | `0.7000` (`11/18`) | `0.8889` (`1.00 / 0.78`) | `0.8438` (`true`) | `4/4` | `0.5381` (`0.2531 / 0.1017`) | `2,870.45 / 3,641.41 ms` (`2,638.24`) |

### Baseline → `+P1` → `+P2` Best Comparison (`3` Repetitions)

| Model + Stage | V2 Syn (`acc`) | V2 Real (`Hits/18`) | Ext V2.1 (`Syn / Real`) | Dev Pos (`met`) | Unans | Top-1 Gap (`PosMin / UnansMax`) | Lat `p50` / `p95` (`CE p50`) | Peak RSS |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `e5-small` Baseline (`94f82c7`) | `0.9500` (`true`) | **`0.7333`** (`12/18`) | `0.8889` (`1.00/0.78`) | `0.7813` (`false`) | `4/4` | `0.5179` (`0.2531 / 0.1486`) | **`722.70 / 1,034.18 ms`** (`602.61`) | `2,573.33 MB` |
| `e5-small` `+P1` (`0a495f0`, `linear`, `top15`) | `0.9500` (`true`) | `0.7000` (`11/18`) | `0.8889` (`1.00/0.78`) | **`0.8438`** (`true`) | `4/4` | **`0.5374`** (`0.2531 / 0.1017`) | `1,066.47 / 1,478.21 ms` (`905.46`) | **`1,938.00 MB`** |
| `e5-small` `+P2` (`7018da6`, `rrf-top20`) | `0.9500` (`true`) | `0.7000` (`11/18`) | `0.8889` (`1.00/0.78`) | `0.8125` (`true`) | `4/4` | `0.5310` (`0.1295 / 0.1017`) | `1,331.56 / 1,985.45 ms` (`1,164.84`) | `2,145.75 MB` |
| `e5-base` Baseline (`94f82c7`) | `0.9500` (`true`) | **`0.7333`** (`12/18`) | `0.8889` (`1.00/0.78`) | `0.7813` (`false`) | `4/4` | `0.5179` (`0.2531 / 0.1486`) | **`876.02 / 1,291.01 ms`** (`698.35`) | **`2,109.19 MB`** |
| `e5-base` `+P1` (`0a495f0`, `linear`, `top15`) | `0.9500` (`true`) | `0.7000` (`11/18`) | `0.8889` (`1.00/0.78`) | **`0.8750`** (`true`) | `4/4` | `0.5371` (`0.2531 / 0.1017`) | `1,298.24 / 1,775.11 ms` (`1,062.87`) | `2,966.69 MB` |
| `e5-base` `+P2` (`7018da6`, `rrf-top15`) | `0.9500` (`true`) | `0.7000` (`11/18`) | `0.8889` (`1.00/0.78`) | **`0.8750`** (`true`) | `4/4` | **`0.5422`** (`0.2531 / 0.1017`) | `1,292.63 / 1,746.70 ms` (`1,066.63`) | `2,918.28 MB` |

### Key Isolated P2 Findings & Why `linear + top15` Remains Preferred Over `rrf(k=60)`

1. **Rank-only `RRF(k=60)` did not outperform `linear (0.75:0.25)` on top of `+P1`**:
   - On `e5-small`, `rrf-top15` **regressed** Dev Recall@5 from `0.8438` (`+P1`) down to `0.7500` (`gold-doc-03` dropped `1.0 -> 0` and `gold-doc-04` dropped `1.0 -> 0.5`). Raising `topN` to `20..40` restored `gold-doc-04` and `gold-flow-02` (`0.5`), stabilizing at `0.8125`, which still trails `+P1` linear (`0.8438`) because `gold-doc-03` remained pushed below Top 5 by short test snippets (`tests/test_tools.py`).
   - On `e5-base`, `rrf-top15` tied `+P1` (`0.8750`), while widening to `rrf-top20..40` slipped to `0.8438` (`gold-flow-02` rank-5 chunk `plan_execute_agent.py:138-194` was displaced by `tests/test_agents.py` / `report/report.md` distractors inside the wider pool).
2. **Diminishing returns & latency cost of widening `rerankTopN` (`20 -> 40`)**:
   - Raising `rerankTopN` from `15` to `40` scaled Jina ONNX CPU inference nearly linearly (`p50`: `1.06s -> 2.81s` on `e5-small`; `1.33s -> 2.87s` on `e5-base`; `p95` up to `3.73s`), without improving Dev Dataset on either model. Only `e5-small rrf-top40` rescued `ext-real-bm25-03` (`Ext V2.1: 0.8889 -> 0.9444`).
3. **Diagnostic takeaway for Stage C (`+P3`)**:
   - Replacing `linear` fusion scores with pure rank-based `RRF(k=60)` discards useful cosine-margin signal on multi-doc/conceptual queries while failing to fix the remaining real-repo blockers: `v2-real-flow-01` & `ext-real-path-01` (5/5 Top-5 slots saturated by `flight_agent/hybrid_agent.py`), `v2-real-flow-02` (exact-lane saturation in `plan_execute_agent.py` displacing `harness.py`), and `gold-edit-02` (cross-lingual gap on 3-line `refund.py`).
   - **Recommendation before Stage C**: Keep `linear (0.75:0.25)` + `rerankTopN = 15` (the `+P1` baseline, already achieving `0.8438` / `0.8750` on Dev Dataset) while keeping `fusionMode: 'rrf'` available opt-in for future comparison, and proceed to **Stage C (`+P3`: exact-lane Stage 1+2 score blending + soft per-file diversity)** pending user confirmation.

## Ablation Study — Stage C (`+P3`: Exact-Lane Stage 1+2 Blending & Soft Per-File Diversity)

- **Pre-Measurement Code Lock Commit**: `f5ac3d3403e494741fcb4376386345f367d61730` (`2026-12-04`):
  - Added opt-in `QuestionRerankPolicy` (`exactLaneAlpha`, `fileDiversityCap`, `fileDiversityPenalty`, validated via `validateRerankPolicy` with defaults `exactLaneAlpha = 1`, `fileDiversityPenalty = 1` unchanged) in `src/questions/retrieval-rerank.ts` and plumbed `rerankPolicy` across `retrieval-types.ts`, `retrieval-admission.ts`, `retrieval.ts`, `graph-types.ts`, and `graph-investigation.ts`. Within exact lanes (`exact-symbol-path`, `exact-qualified`, `exact-simple`, `exact-path`), Stage 2 blends `exactLaneAlpha * ce + (1 - exactLaneAlpha) * stage1` while keeping `semantic` pure CE; monotonic per-file soft damping scales excess candidates beyond `fileDiversityCap` by `fileDiversityPenalty ** (count - cap)` and re-sorts so contract non-increasing within-lane invariants remain intact (`209/209` unit tests passing in both TS and built `dist/`).
- **Selected Base Pipeline**: `linear (0.75:0.25)` + `rerankTopN = 15` + `P1` (`jina-reranker-v2-base-multilingual`), user-confirmed before execution.
- **Artifacts**:
  - 5-point 1-rep sweep per model: `.agent-work/2026-12-02/rag-reranking-and-golden-dataset/ablation-p3-sweep-e5-{small,base}.json` (`peakRssMb = 2,117.01 MB` for `e5-small`, `2,666.86 MB` for `e5-base`).
  - 3-rep Option-B confirmation on the shared winning Stage C policy (`p3-both-a050-p065`: `exactLaneAlpha = 0.5, fileDiversityCap = 2, fileDiversityPenalty = 0.65`): `.agent-work/2026-12-02/rag-reranking-and-golden-dataset/ablation-p3-best-e5-{small,base}.json`.

### 1-Rep `P3` Blend & Diversity Sweep vs `+P1` (`linear`, `top15`)

| Model | Variant (`alpha` / `cap` / `penalty`) | V2 Syn (`allBands` / `acc`) | V2 Real (`Hits/18`) | Ext V2.1 (`Syn / Real`) | Dev Pos (`met`) | Unans | Top-1 Gap (`PosMin / UnansMax`) | Lat `p50` / `p95` (`CE p50`) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `e5-small` | `+P1` (`1.0 / - / 1.0`, 3-rep) | `0.9500` (`true / true`) | `0.7000` (`11/18`) | `0.8889` (`1.00 / 0.78`) | `0.8438` (`true`) | `4/4` | `0.5374` (`0.2531 / 0.1017`) | `1,066.47 / 1,478.21 ms` (`905.46`) |
| `e5-small` | `p3-blend-050` (`0.50 / - / 1.0`) | `0.9500` (`true / false*`) | `0.7000` (`11/18`) | `0.8889` (`1.00 / 0.78`) | `0.8438` (`true`) | `4/4` | `0.5377` (`0.2531 / 0.1017`) | `1,034.02 / 1,476.16 ms` (`841.65`) |
| `e5-small` | `p3-blend-035` (`0.35 / - / 1.0`) | `0.9500` (`true / false*`) | `0.7000` (`11/18`) | `0.8889` (`1.00 / 0.78`) | `0.8438` (`true`) | `4/4` | **`0.5378`** (`0.2531 / 0.1017`) | `998.09 / 1,356.22 ms` (`832.91`) |
| `e5-small` | `p3-div-c2-p065` (`1.0 / 2 / 0.65`) | `0.9500` (`true / false*`) | **`0.7667`** (`13/18`) | `0.8889` (`1.00 / 0.78`) | `0.8438` (`true`) | `4/4` | `0.5374` (`0.2531 / 0.1017`) | `999.77 / 1,358.17 ms` (`812.72`) |
| `e5-small` | **`p3-both-a050-p065`** (`0.50 / 2 / 0.65`) | `0.9500` (`true / false*`) | **`0.7667`** (`13/18`) | `0.8889` (`1.00 / 0.78`) | `0.8438` (`true`) | `4/4` | `0.5377` (`0.2531 / 0.1017`) | **`988.55 / 1,369.78 ms`** (`835.68`) |
| `e5-small` | `p3-both-a050-p050` (`0.50 / 2 / 0.50`) | `0.9500` (`true / false*`) | **`0.7667`** (`13/18`) | `0.8889` (`1.00 / 0.78`) | `0.8438` (`true`) | `4/4` | `0.5377` (`0.2531 / 0.1017`) | `1,022.23 / 1,416.55 ms` (`867.05`) |
| `e5-base` | `+P1` (`1.0 / - / 1.0`, 3-rep) | `0.9500` (`true / true`) | `0.7000` (`11/18`) | `0.8889` (`1.00 / 0.78`) | **`0.8750`** (`true`) | `4/4` | `0.5371` (`0.2531 / 0.1017`) | `1,298.24 / 1,775.11 ms` (`1,062.87`) |
| `e5-base` | `p3-blend-050` (`0.50 / - / 1.0`) | `0.9500` (`true / false*`) | `0.7000` (`11/18`) | `0.8889` (`1.00 / 0.78`) | **`0.8750`** (`true`) | `4/4` | `0.5322` (`0.2531 / 0.1017`) | `1,184.53 / 1,570.60 ms` (`936.55`) |
| `e5-base` | `p3-blend-035` (`0.35 / - / 1.0`) | `0.9500` (`true / false*`) | `0.7000` (`11/18`) | `0.8889` (`1.00 / 0.78`) | **`0.8750`** (`true`) | `4/4` | `0.5307` (`0.2531 / 0.1017`) | `1,198.76 / 1,549.08 ms` (`955.74`) |
| `e5-base` | `p3-div-c2-p065` (`1.0 / 2 / 0.65`) | `0.9500` (`true / false*`) | `0.7667` (`13/18`) | `0.8889` (`1.00 / 0.78`) | **`0.8750`** (`true`) | `4/4` | `0.5371` (`0.2531 / 0.1017`) | `1,207.17 / 1,532.60 ms` (`936.20`) |
| `e5-base` | **`p3-both-a050-p065`** (`0.50 / 2 / 0.65`) | `0.9500` (`true / false*`) | **`0.8000`** (`14/18`) | `0.8889` (`1.00 / 0.78`) | **`0.8750`** (`true`) | `4/4` | `0.5322` (`0.2531 / 0.1017`) | `1,206.21 / 1,542.77 ms` (`951.27`) |
| `e5-base` | `p3-both-a050-p050` (`0.50 / 2 / 0.50`) | `0.9500` (`true / false*`) | **`0.8000`** (`14/18`) | `0.8889` (`1.00 / 0.78`) | `0.8438` (`true`) | `4/4` | `0.5322` (`0.2531 / 0.1017`) | **`1,177.62 / 1,588.31 ms`** (`921.90`) |

### End-to-End Progression: Baseline → `+P1` → `+P2` → `+P3` (`3` Repetitions)

| Model + Stage | V2 Syn (`acc`) | V2 Real (`Hits/18`) | Ext V2.1 (`Syn / Real`) | Dev Pos (`met`) | Unans | Top-1 Gap (`PosMin / UnansMax`) | Lat `p50` / `p95` (`CE p50`) | Peak RSS |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `e5-small` Baseline (`94f82c7`) | `0.9500` (`true`) | `0.7333` (`12/18`) | `0.8889` (`1.00/0.78`) | `0.7813` (`false`) | `4/4` | `0.5179` (`0.2531 / 0.1486`) | **`722.70 / 1,034.18 ms`** (`602.61`) | `2,573.33 MB` |
| `e5-small` `+P1` (`0a495f0`) | `0.9500` (`true`) | `0.7000` (`11/18`) | `0.8889` (`1.00/0.78`) | **`0.8438`** (`true`) | `4/4` | `0.5374` (`0.2531 / 0.1017`) | `1,066.47 / 1,478.21 ms` (`905.46`) | **`1,938.00 MB`** |
| `e5-small` `+P2` (`7018da6`, `rrf-top20`) | `0.9500` (`true`) | `0.7000` (`11/18`) | `0.8889` (`1.00/0.78`) | `0.8125` (`true`) | `4/4` | `0.5310` (`0.1295 / 0.1017`) | `1,331.56 / 1,985.45 ms` (`1,164.84`) | `2,145.75 MB` |
| `e5-small` **`+P3`** (`f5ac3d3`, `a0.5+c2/p0.65`) | `0.9500` (`true`) | **`0.7667`** (`13/18`) | `0.8889` (`1.00/0.78`) | **`0.8438`** (`true`) | `4/4` | **`0.5377`** (`0.2531 / 0.1017`) | `1,002.62 / 1,396.34 ms` (`832.34`) | `2,063.44 MB` |
| `e5-base` Baseline (`94f82c7`) | `0.9500` (`true`) | `0.7333` (`12/18`) | `0.8889` (`1.00/0.78`) | `0.7813` (`false`) | `4/4` | `0.5179` (`0.2531 / 0.1486`) | **`876.02 / 1,291.01 ms`** (`698.35`) | **`2,109.19 MB`** |
| `e5-base` `+P1` (`0a495f0`) | `0.9500` (`true`) | `0.7000` (`11/18`) | `0.8889` (`1.00/0.78`) | **`0.8750`** (`true`) | `4/4` | `0.5371` (`0.2531 / 0.1017`) | `1,298.24 / 1,775.11 ms` (`1,062.87`) | `2,966.69 MB` |
| `e5-base` `+P2` (`7018da6`, `rrf-top15`) | `0.9500` (`true`) | `0.7000` (`11/18`) | `0.8889` (`1.00/0.78`) | **`0.8750`** (`true`) | `4/4` | **`0.5422`** (`0.2531 / 0.1017`) | `1,292.63 / 1,746.70 ms` (`1,066.63`) | `2,918.28 MB` |
| `e5-base` **`+P3`** (`f5ac3d3`, `a0.5+c2/p0.65`) | `0.9500` (`true`) | **`0.8000`** (`14/18`) | `0.8889` (`1.00/0.78`) | **`0.8750`** (`true`) | `4/4` | `0.5322` (`0.2531 / 0.1017`) | `1,181.93 / 1,581.74 ms` (`948.30`) | `2,939.27 MB` |

### Key Isolated P3 Findings & Tuned Candidate Summary

1. **Both P3 sub-levers are complementary on real multi-file code queries**:
   - **Exact-lane blending alone** (`p3-blend-050`, `p3-blend-035`) could not unblock `v2-real-flow-01` because `flight_agent/hybrid_agent.py` still held 5/5 Top-5 `exact-simple` slots (`V2 Real` stayed `0.7000`).
   - **Soft per-file diversity alone** (`p3-div-c2-p065`) broke single-file Top-5 saturation on `v2-real-flow-01` (`1/3 -> 3/3` hits!), lifting `V2 Real` from `0.7000` to `0.7667` on both models while leaving `Dev Dataset` untouched (`0.8438` / `0.8750`).
   - **Combined (`exactLaneAlpha = 0.5, fileDiversityCap = 2, fileDiversityPenalty = 0.65`)** on `e5-base` unlocked **synergy**: capping `plan_execute_agent.py` to 2 slots + blending Stage 1 lexical/cosine signal rescued `v2-real-flow-02` (`2/3 -> 3/3`), lifting **`V2 Real` to `0.8000` (`14/18`)** (only `v2-real-config-02` remaining) while holding **`Dev Dataset = 0.8750`** (`EN = 0.9375, VI = 0.8125, identifier = 1.0, paraphrase = 0.8182`), **`V2 Syn = 0.9500` (`accepted: true`)**, **`Ext V2.1 = 0.8889`**, and **`Unans = 4/4`**.
   - **Calibration boundary (`0.65` vs `0.50`)**: Over-damping to `fileDiversityPenalty = 0.50` (`p3-both-a050-p050`) dropped `gold-doc-04` on `e5-base` (`0.8750 -> 0.8438`), confirming `fileDiversityCap = 2, fileDiversityPenalty = 0.65` as the sweet spot.
2. **Candidate Recommendation Before Step 5 (New Independent Golden Dataset)**:
   - **Strongest Quality Candidate**: `multilingual-e5-base` + `75:25 linear` + `P1` + `jina-reranker-v2-base-multilingual (top15)` + `P3 (exactLaneAlpha = 0.5, fileDiversityCap = 2, fileDiversityPenalty = 0.65)` -> **`Dev = 0.8750`**, **`V2 Real = 0.8000`**, **`V2 Syn = 0.9500`**, **`Ext V2.1 = 0.8889`**, **`Unans = 4/4`**, **`Top-1 Gap = 0.5322`**, **`Lat p50 = 1,181.93 ms`**, `Peak RSS = 2,939.27 MB`.
   - **Lower-RAM Companion Candidate**: `multilingual-e5-small` with the exact same `P1 + linear(75:25) + top15 + P3(a0.5, c2, p0.65)` pipeline -> **`Dev = 0.8438`**, **`V2 Real = 0.7667`**, **`V2 Syn = 0.9500`**, **`Ext V2.1 = 0.8889`**, **`Unans = 4/4`**, **`Lat p50 = 1,002.62 ms`**, `Peak RSS = 2,063.44 MB`.

## Step 5 & Step 6 — Independent Golden Dataset (`uc02-retrieval-golden-v2`) One-Shot Final Evaluation

- **Locked Independent Dataset (`Step 5`)**: `uc02-retrieval-golden-v2` (`20` new non-overlapping cases over pinned `SE373-Flight-Agent` `eb69398e0c1a3656eb4dbc93545aeba58ca3978f` + independent in-memory `v2Golden` edit modifying `flight_agent/failure_modes.py:72-84` [`classify_tool_timeout`] and adding `flight_agent/pricing.py` while deleting `tests/test_models.py`; `16` positive + `4` unanswerable [`2` `confirmed-not-found`, `2` `out-of-scope-unanswerable`]; `10` EN / `10` VI; all `4/4` `cross-file-flow` spanning `2` files; `#12`/`#13` routed 100% through Lane 5 BM25; `0` overlap with `uc02-retrieval-golden-v1`, `V2 Real`, or `Extension V2.1`; `26/26` gold spans contained inside single P1 chunks).
  - **Dataset Lock Commit**: `5e791bbb7162c0752466679f53aac61989b4bbdc` (`2026-12-04`; `eval/questions/recall-golden-v2-cases.ts`, `eval/questions/recall-golden-eval.ts`, `tests/runtime/unit/question-recall-golden-v2.test.ts`; `210/210` UC-02 unit tests passing in TS and `dist/`).
  - **Locked Inventory Digests**:
    - `v1ManifestDigest`: `sha256:8450c56acc908c8a8b59c18df3dd39fbed98cfa8058536354072e0227efc3183`
    - `v2ManifestDigest`: `sha256:cbd7d2278a9722940e692261b6d6a9d9dd5f2aa383cbd180b7a35b1b6627f3ef`
    - `e5-base` `inventoryDigest`: `sha256:980299c9540f21663846873b3371935782f8c6f60495bce1f22909be560b2227`
    - `e5-small` `inventoryDigest`: `sha256:c16a873fb1d31098eea424fa5bdac322d5dcdfa8ce862c74fdfbca2a307b9c2d`
- **One-Shot Evaluation Rule (`Step 6`)**: Both locked candidates (`P1` + `linear 75:25` + `jina-reranker-v2-base-multilingual` `topN = 15` + `P3` `{ exactLaneAlpha: 0.5, fileDiversityCap: 2, fileDiversityPenalty: 0.65 }`) were executed **once** per model across `3` deterministic repetitions (`[1, 2, 3]`) into `.agent-work/2026-12-02/rag-reranking-and-golden-dataset/golden-v2-final-e5-{base,small}.json`, with **zero post-hoc tuning** afterward.

### Step 6 Results on Independent Golden Dataset `uc02-retrieval-golden-v2` (`3` Repetitions)

| Metric | `multilingual-e5-base` (Locked Pipeline) | `multilingual-e5-small` (Locked Pipeline) |
| --- | --- | --- |
| **Macro Recall@5 (`>= 0.80`)** | **`0.8750`** (`met: true`) | **`0.9688`** (`met: true`) |
| `exact-symbol-path` (`3` cases) | `1.0000` (`3/3`) | `1.0000` (`3/3`) |
| `cross-file-flow` (`4` cases / `8` spans) | `1.0000` (`8/8`) | `1.0000` (`8/8`) |
| `config-architecture-docs` (`4` cases / `6` spans) | `0.7500` (`4/6`) | **`1.0000`** (`6/6`) |
| `lexical-bm25-file-purpose` (`3` cases / `6` spans) | `0.8333` (`5/6`) | **`1.0000`** (`6/6`) |
| `post-edit-refresh` (`2` cases / `3` spans) | `0.7500` (`2/3`) | `0.7500` (`2/3`) |
| EN / VI Positive Recall@5 | `0.8125` / `0.9375` | **`0.9375` / `1.0000`** |
| Identifier / Paraphrase Recall@5 | `1.0000` / `0.8182` | `1.0000` / **`0.9545`** |
| **Unanswerable Gates** | **`4/4`** (`1.0`) | **`4/4`** (`1.0`) |
| **Incremental `v2Golden` Refresh** | **`refreshVerified: true`** (`v2Sync=462 ms`, `reused=367`, `writes=9`) | **`refreshVerified: true`** (`v2Sync=411 ms`, `reused=367`, `writes=9`) |
| Top-1 Score Gap (`PosMean / PosMin / UnansMax`) | `0.6313` (`0.7534 / 0.4927 / 0.1642`) | **`0.6500`** (`0.7618 / 0.4927 / 0.1642`) |
| Latency (`count=60`: `mean / p50 / p95 / max`) | `1,313.43 / 1,296.25 / 1,740.70 / 1,878.17 ms` (`CE p50=1,096.42`) | `1,390.91 / 1,422.55 / 1,809.85 / 1,918.30 ms` (`CE p50=1,226.28`) |
| Peak RSS / Cold Index v1 / DB v1 Bytes | `1,859.21 MB` / `12,451 ms` / `13,533,184` B (~`12.91 MiB`) | **`1,412.60 MB` / `10,153 ms` / `7,299,072` B (~`6.96 MiB`)** |

### Complete Failure & Partial-Match Diagnostics on `uc02-retrieval-golden-v2` (No Tuning Applied)

| Model | Case ID (`Recall@5`) | Missed Gold Span(s) | Retrieved Top-5 Spans (`path:lines [lane, score]`) | Observed Root Cause |
| --- | --- | --- | --- | --- |
| `e5-base` | `g2-doc-02` (`0.00`, `0/2`) | `report/report.md:709-723`, `739-756` | `report.md:916-920` (`sem 0.5553`), `621-644` (`0.5364`), `main.py:44-67` (`0.3054`), `report.md:645-654` (`0.2907`), `README.md:151-182` (`0.2129`) | Chunk `report.md:707-758` (`#### ReAct..Hybrid`) did not enter Stage 1 Top-15 under `e5-base` (`e5-small` ranked both spans `r1`). |
| `e5-base` | `g2-lex-02` (`0.50`, `1/2`) | `evaluation/evaluate.py:334-352` (`count_tool_calls`) | `evaluate.py:264-294` (`sem 0.8131`), `hybrid_agent.py:161-209` (`0.7624`), `106-160` (`0.6450`), `report.md:707-758` (`0.5154`), `394-435` (`0.5146`) | Span 1 (`has_clear_trace`) hit `r1`, while Span 2 fell outside `e5-base` Stage 1 Top-15 behind `"replan_count"` matches in `hybrid_agent.py` (`e5-small` kept it at `r4`). |
| `e5-base` & `e5-small` | `g2-edit-02` (`0.50`, `1/2`) | `tests/test_harness.py:54-59` (`test_check_constraints_rejects_invalid_flight`) | `e5-base`: `test_harness.py:32-43` (`exact-simple 0.4938`), `46-51` (`sem 0.6238`), `test_agents.py:553-594` (`0.5456`), `report.md:262-273` (`0.5250`), `test_agents.py:631-666` (`0.5166`); `e5-small`: `test_harness.py:32-43`, `46-51`, `test_agents.py:553-594`, `631-666`, `test_failure_modes.py:252-288` | Paraphrase matched `harness` fixture (`exact-simple`) plus Span 1 (`test_harness.py:46-51`, `r2`), while Span 2 stayed outside semantic Top-5 behind other `constraint_violation` test functions. |

### Cross-Suite Synthesis Across All 5 Evaluation Suites (Locked Tuned Pipeline)

| Pipeline (`linear 75:25 + P1 + Jina top15 + P3 a0.5/c2/p0.65`) | V2 Syn (`acc`) | V2 Real | Ext V2.1 | Dev Dataset (`v1`) | **Golden Dataset (`v2`)** | Unans (`Dev / Gold2`) | Stage C 4-Suite Lat `p50` | Stage C 4-Suite RSS / DB v1 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **`multilingual-e5-small` (`384d`)** | `0.9500` (`true`) | `0.7667` (`13/18`) | `0.8889` | `0.8438` (`true`) | **`0.9688`** (`true`, `25/26`) | `4/4` / `4/4` | **`1,002.62 ms`** | **`2,063.44 MB` / `7.30 MB`** |
| **`multilingual-e5-base` (`768d`)** | `0.9500` (`true`) | **`0.8000`** (`14/18`) | `0.8889` | **`0.8750`** (`true`) | `0.8750` (`true`, `22/26`) | `4/4` / `4/4` | `1,181.93 ms` | `2,939.27 MB` / `13.53 MB` |

### Locked Default Configuration (`Mục 5` — Approved 2026-12-04)

- **Approved & Implemented Default Configuration**: **`multilingual-e5-small` (`384d`) + `P1` (`formatQuestionEmbeddingPassage` + identical-span dedup) + `linear (0.75:0.25)` + `jina-reranker-v2-base-multilingual` (`rerankTopN = 15`) + `P3` (`exactLaneAlpha = 0.5, fileDiversityCap = 2, fileDiversityPenalty = 0.65`)**:
  - Leads the untouched held-out **`uc02-retrieval-golden-v2`** benchmark at **`0.9688` Recall@5** (`1.0000` on `exact-symbol-path`, `cross-file-flow`, `config-architecture-docs`, and `lexical-bm25-file-purpose`; `4/4` unanswerable; `Top-1 Gap = 0.6500`), holds a slightly higher unweighted 5-suite macro mean (`0.8836` vs `0.8778`), preserves the existing **`384`-dim** profile ceiling, cuts SQLite index storage nearly in half (`7.30 MB` vs `13.53 MB`), and uses `~876 MB` less peak RSS on Stage C 4-suite runs (`2.06 GB` vs `2.94 GB`).
- **Optional High-Dimension Profile (`768d`)**: Retain `multilingual-e5-base` (and `bge-reranker-v2-m3` / `rrf` / explicit `rerankPolicy` overrides) as explicit opt-in host options when `V2 Real` (`0.8000`) / `Dev v1` (`0.8750`) margins outweigh `~2x` DB footprint and `+~0.9 GB` RSS.
- **Status**: **Locked & wired in `src/questions/`** (`DEFAULT_LOCAL_EMBEDDING_VARIANT`, `DEFAULT_LOCAL_RERANKER_VARIANT`, `DEFAULT_FUSION_MODE`, `DEFAULT_FUSION_WEIGHTS`, `DEFAULT_RERANK_TOP_N`, `DEFAULT_RERANK_POLICY`, and `embedding-passage.ts`), with all Step 6 Golden v2 numbers preserved verbatim and zero post-hoc tuning.

## Remaining Gated Scope

- `T017–T018`, `G-LIVE`, `G-QUALITY`, live LLM answer quality, held-out private admission, durable question sessions, and protected-branch merges remain **gated and unexecuted**.

## Post-PR #365 CodeRabbit Repair Re-Verification (All 5 Datasets, 3 Repetitions)

Following PR #365 CodeRabbit review fixes across [`a4baf3b8`](../../../src/questions/retrieval-rerank.ts) (20 findings across `eval/questions/recall-golden-eval.ts`, `eval/questions/recall-validation.ts`, `src/questions/reranker.ts`, `src/questions/retrieval-admission.ts`, `src/questions/retrieval.ts`, `src/questions/retrieval-rerank.ts`, tests, and contracts) and [`b8e79ad7`](../../../src/questions/embedding-passage.ts) (the 2 mandatory repairs: `QUESTION_EMBEDDING_PASSAGE_FORMAT_VERSION = 'plain-text/1'` index/retrieval invalidation & rebuild, and partial `rerankPolicy` Mục 5 default preservation unless explicitly disabled), all **5 benchmarks** were re-executed across **3 repetitions** under identical pinned assets (`SE373-Flight-Agent@eb69398`, `jina-reranker-v2-base-multilingual` `model_quantized.onnx`, `multilingual-e5-small` vs `multilingual-e5-base`) with **zero** post-hoc config or dataset tuning into new `.agent-work/2026-12-02/rag-reranking-and-golden-dataset/*post-pr365-fix*.json` artifacts.

### Before (`5e791bbb`) vs After (`b8e79ad7`) Across All 5 Datasets

| Model | Stage / Profile | Suite | Recall@5 (Before -> After) | MRR@5 (Before -> After) | Unanswerable / Status | Refresh / 3/3 Rep Determinism | Lat p50 / CE (Before -> After) | Peak RSS / SQLite DB (Before -> After) |
| :--- | :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **`e5-small` (`384d`)** | Stage C Matrix (`medium`) | **Benchmark V2 Synthetic** (`30` pos, `6` abs) | `0.9500` -> **`0.9500`** (`0.0000`) | `—` | `accepted: true` (`0.95/0.95/0.95`) | `3/3` identical | `1,002.62 / 832.34` -> `1,027.86 / 877.41 ms` | `2,063.44 -> 2,148.22 MB` / `—` |
| **`e5-small` (`384d`)** | Stage C Matrix (`medium`) | **Benchmark V2 Real** (`12` cases) | `0.7667` -> **`0.7667`** (`0.0000`) | `—` | `accepted: false` (`14/18` req) | `3/3` identical | (shared matrix run) | `—` / `7,299,072 B` (`0 B`) |
| **`e5-small` (`384d`)** | Stage C Matrix (`medium`) | **Extension V2.1** (`18` cases) | `0.8889` -> **`0.8889`** (`0.0000`) | `—` | `16/18` | `3/3` identical | (shared matrix run) | (shared matrix run) |
| **`e5-small` (`384d`)** | Stage C Matrix (`medium`) | **Dev Dataset v1** (`16` pos + `4` unans) | `0.8438` (`20/24`) -> **`0.8438`** (`20/24`) | `0.8021` -> **`0.8021`** | `4/4` -> **`2/4`** (`Gap 0.5377`) | `true` / `3/3` identical | (shared matrix run) | (shared matrix run) |
| **`e5-small` (`384d`)** | Held-out (`medium`) | **Golden Dataset v2** (`16` pos + `4` unans) | `0.9688` (`25/26`) -> **`0.9688`** (`25/26`) | `0.9063` -> **`0.9063`** | `4/4` -> **`2/4`** (`Gap 0.6500`) | `true` (`367`/`9`) / `3/3` identical | `1,422.55 / 1,226.28` -> `1,328.58 / 1,131.10 ms` | `1,412.60 -> 1,535.88 MB` / `7,299,072 B` (`0 B`) |
| **`e5-small` (`384d`)** | Diagnostic (`large`) | **Golden Dataset v2** (`16` pos + `4` unans) | `0.9688` -> **`0.9688`** (`25/26`) | `0.9063` -> **`0.9063`** | **`4/4`** (`Gap 0.6500`) | `true` (`367`/`9`) / `3/3` identical | `1,272.74 / 1,112.93 ms` | `1,576.80 MB` / `7,299,072 B` |
| **`e5-base` (`768d`)** | Stage C Matrix (`medium`) | **Benchmark V2 Synthetic** (`30` pos, `6` abs) | `0.9500` -> **`0.9500`** (`0.0000`) | `—` | `accepted: true` (`0.95/0.95/0.95`) | `3/3` identical | `1,181.93 / 948.30` -> `1,195.14 / 990.63 ms` | `2,939.27 -> 2,970.94 MB` / `—` |
| **`e5-base` (`768d`)** | Stage C Matrix (`medium`) | **Benchmark V2 Real** (`12` cases) | `0.8000` -> **`0.8000`** (`0.0000`) | `—` | `accepted: false` (`14/18` req) | `3/3` identical | (shared matrix run) | `—` / `13,533,184 B` (`0 B`) |
| **`e5-base` (`768d`)** | Stage C Matrix (`medium`) | **Extension V2.1** (`18` cases) | `0.8889` -> **`0.8889`** (`0.0000`) | `—` | `16/18` | `3/3` identical | (shared matrix run) | (shared matrix run) |
| **`e5-base` (`768d`)** | Stage C Matrix (`medium`) | **Dev Dataset v1** (`16` pos + `4` unans) | `0.8750` (`21/24`) -> **`0.8750`** (`21/24`) | `0.8125` -> **`0.8125`** | `4/4` -> **`2/4`** (`Gap 0.5322`) | `true` / `3/3` identical | (shared matrix run) | (shared matrix run) |
| **`e5-base` (`768d`)** | Held-out (`medium`) | **Golden Dataset v2** (`16` pos + `4` unans) | `0.8750` (`22/26`) -> **`0.8750`** (`22/26`) | `0.8333` -> **`0.8333`** | `4/4` -> **`2/4`** (`Gap 0.6313`) | `true` (`367`/`9`) / `3/3` identical | `1,296.25 / 1,096.42` -> `1,384.98 / 1,124.57 ms` | `1,859.21 -> 2,064.65 MB` / `13,533,184 B` (`0 B`) |
| **`e5-base` (`768d`)** | Diagnostic (`large`) | **Golden Dataset v2** (`16` pos + `4` unans) | `0.8750` -> **`0.8750`** (`22/26`) | `0.8333` -> **`0.8333`** | **`4/4`** (`Gap 0.6313`) | `true` (`367`/`9`) / `3/3` identical | `1,317.42 / 1,110.72 ms` | `2,079.31 MB` / `13,533,184 B` |

### Explanation of Observed Comparisons and Deltas

1. **Zero delta across all ranking, citation-separation, refresh, and storage-size metrics**: Every `Recall@5`, hit count, `MRR@5`, `Top-1 Gap` (`0.6500` / `0.6313` on Golden v2; `0.5377` / `0.5322` on Dev v1), `Post-Edit Refresh` (`true`, `367` reused chunks, `9` new vector writes on Golden v2), `3/3` repetition consistency, and persisted SQLite DB byte size (`7,299,072 B` for `e5-small`; `13,533,184 B` for `e5-base`) is **identical** before and after the repairs. Adding `passageFormatVersion: 'plain-text/1'` preserves exact ranking semantics on fresh indexes, and partial `rerankPolicy` resolution leaves omitted/full `Mục 5` defaults untouched.
2. **Confirmed-absence `Unanswerable` delta (`4/4` -> `2/4` under `medium`, `4/4` under `large`)**: CodeRabbit Minor #2 tightened `eval/questions/recall-golden-eval.ts` so `confirmed-not-found` requires `receipt.scope` to equal the **full sorted canonical corpus manifest** (`20` files on `SE373-Flight-Agent`, instead of the prior `6`-file `.slice(0, 6)` prefix used in the harness). Scanning all `20` files page-by-page at `maxSpanLines = 120` in `proveAbsence()` (`src/questions/retrieval-absence.ts`) requires **`51` guarded `read` calls** and **`~141 KB`** total bytes, exceeding `QUESTION_FIXTURE_PROFILES[1]` (`medium`: `maxToolCalls = 36`, `maxReturnedBytes = 98,304`) and terminating cleanly with `outcome: 'budget-exhausted'` (`gold-unans-01/02` and `g2-unans-01/02`). Re-running `Golden Dataset v2` diagnostically under unmodified shipped `QUESTION_FIXTURE_PROFILES[2]` (`large`: `maxToolCalls = 72`, `maxReturnedBytes = 262,144`) achieves **`4/4` Unanswerable** (`confirmed-not-found` `2/2`, `out-of-scope` `2/2`) with identical `0.9688` / `0.8750` `Recall@5`. Meanwhile `Benchmark V2` (`recall-v2.ts`) was unaffected by the CodeRabbit golden-evaluator tightening and retains `V2 Syn accepted: true` (`0.9500`) and `V2 Real` `0.7667` / `0.8000` under `medium`.
3. **Minor latency and RSS deltas**: End-to-end `p50` variance (`+13.21 ms` to `+25.24 ms` on 4-suite runs; `-93.97 ms` on `e5-small` / `+88.73 ms` on `e5-base` on Golden v2) and `Peak RSS` (`~32–205 MB`) reflect normal single-process CPU/ONNX variance alongside `passageFormatVersion` validation, `control.work` tracking in Stage 2, and explicit ONNX session `release()` support.
