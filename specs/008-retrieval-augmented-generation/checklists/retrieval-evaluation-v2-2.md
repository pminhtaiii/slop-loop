# UC-02 Reranking & Golden Dataset Evaluation Record V2.2 (`question-retrieval-benchmark/2` + `uc02-retrieval-extension-v2-1` + `uc02-retrieval-golden-v1`)

- **Date**: 2026-12-03
- **Feature**: `specs/008-retrieval-augmented-generation` (`feat/rag-reranking-and-golden-dataset` — Stage 2 cross-encoder reranking with `jina-reranker-v2-base-multilingual`, configurable `Semantic : BM25` fusion weights, `graph.ts` `searchLexical` forwarding repair, and 20-case Golden Dataset `uc02-retrieval-golden-v1`)
- **Scope Tier**: Controlled retrieval-stage evaluation with real local quantized ONNX embeddings (`multilingual-e5-small`, `multilingual-e5-base`), local quantized ONNX cross-encoder (`jina-reranker-v2-base-multilingual`), persistent SQLite + `sqlite-vec`, Contentless SQLite FTS5 (`content=''`, `contentless_delete=1`), and external `SE373-Flight-Agent` host checkout; no live LLM calls, scripted model decisions only.
- **Matrix Status**: Covers **Configs 1–8** (3 deterministic repetitions per config, `258` timed queries per config per embedding model). **Configs 9–10** (`bge-reranker-v2-m3` at `75:25` for `multilingual-e5-small` and `multilingual-e5-base`) are authorized as an additive follow-up and will be recorded once executed.

## Locked Pre-Measurement Provenance (Configs 1–8)

- **Pre-Measurement Code Lock Commit**: `94f82c7811356fca268aec6b3047a068f96b53bc` (clean working tree; no source or dataset edits after lock; results saved to `.agent-work/2026-12-02/rag-reranking-and-golden-dataset/matrix-e5-small.json` and `matrix-e5-base.json`).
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
  - **Golden Dataset (`uc02-retrieval-golden-v1`, `20` non-overlapping `SE373-Flight-Agent` cases: `16` positive [`24` gold spans] + `4` unanswerable)**:
    - `multilingual-e5-small`: `sha256:7175e8f4233eb2a853b437d755dcc728a33f8ebd0af7bfc6f2d670d07cab5b07`
    - `multilingual-e5-base`: `sha256:a2ab12eb856dd6f2d86245c50e0e3a69c3cc7bfc6261abbcb74f7015fc482489`
- **Pinned Host Model Artifacts**:
  - `multilingual-e5-small` (`384`d, `512` tokens, `118,308,185` B ONNX): `multilingual-e5-small/q8/mean-pooling/1:c62025691c12fb88be5397f8514062929f0da3451b9f57f13bf53d87f2eb1d7a` (profile digest `sha256:9e973646f40b89ae0a8b8df0e626b0de31e7b1c02e9fdbd7f0a455ff2ac58178`)
  - `multilingual-e5-base` (`768`d, `512` tokens, `278,647,662` B ONNX): `multilingual-e5-base/q8/mean-pooling/1:04ada866028c746f8a3da586eb112d265dc3459f1d0ac170d8d236cb3cf94bef` (profile digest `sha256:b24a75c207d7158ae5a43b266efd45732e0e5db5514bfbcd7241d8e988043fa9`)
  - `jina-reranker-v2-base-multilingual` (`1024` tokens, `279,577,152` B ONNX, `rerankTopN: 15`, `sigmoid(logit)` within each of the 5 lanes): `5f99a201c4da9b964ea8cb808a6fbbfd55039f80456d90c4abfa8568856fddd4`
- **Retrieval Changes Active Across All 8 Configs**:
  1. `src/questions/graph.ts` now forwards `index.searchLexical`, `fusionWeights`, `reranker`, and `rerankTopN` into `createQuestionRetrieval` (fixing the dropped `searchLexical` binding present during V2.1 graph turns).
  2. Configurable `fusionWeights` (`75:25` vs `70:30` for `cosine : normalizedBm25` in the `semantic` lane when `lexicalMatches` is non-empty).
  3. Stage 2 cross-encoder reranking via guarded `repository.readSpan()` (`0` SQLite raw-text persistence, `0` LLM `maxToolCalls` charges, strict 5-lane order preserved).

## 8-Configuration Quality & Latency Matrix (3 Repetitions)

All `8` configurations were `100%` deterministic across repetitions `1`, `2`, and `3` (`det=true` across every track, case, and metric).

| # | Embedding | Fusion (`Sem:BM25`) | Reranker | `effectiveConfigDigest` | V2 Syn (`sm / md / lg` \| `acc`) | V2 Real (`Hits/18`) | Ext V2.1 (`Syn / Real`) | Golden Pos (`Hits/24`) | Unans | Top-1 Gap | Lat `p50` / `p95` (`CE p50`) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `e5-small` | `75:25` | OFF | `sha256:c99f46f...` | `0.8833` (`0.95/0.75/0.95` \| `false`) | `0.6000` (`10/18`) | `0.9444` (`1.00/0.8889`) | `0.6875` | `4/4` | `0.0425` | `105.59` / `189.52 ms` (`0`) |
| 2 | `e5-small` | `70:30` | OFF | `sha256:f0f8e7f...` | `0.8833` (`0.95/0.75/0.95` \| `false`) | `0.6000` (`10/18`) | `0.9444` (`1.00/0.8889`) | `0.6563` | `4/4` | `0.0433` | `102.58` / `184.32 ms` (`0`) |
| 3 | `e5-small` | `75:25` | **Jina v2** | `sha256:b81d4df...` | **`0.9500`** (`0.95/0.95/0.95` \| **`true`**) | **`0.7333`** (`12/18`) | `0.8889` (`1.00/0.7778`) | **`0.7813`** | `4/4` | **`0.5179`** | `722.70` / `1034.18 ms` (`602.61`) |
| 4 | `e5-small` | `70:30` | **Jina v2** | `sha256:db3c2ec...` | **`0.9500`** (`0.95/0.95/0.95` \| **`true`**) | **`0.7333`** (`12/18`) | `0.8889` (`1.00/0.7778`) | **`0.7813`** | `4/4` | **`0.5179`** | `762.54` / `1178.25 ms` (`620.54`) |
| 5 | `e5-base` | `75:25` | OFF | `sha256:2908f4e...` | `0.9167` (`0.95/0.85/0.95` \| `false`) | **`0.7333`** (`12/18`) | `0.9444` (`1.00/0.8889`) | `0.7188` | `4/4` | `0.0431` | `151.18` / `284.30 ms` (`0`) |
| 6 | `e5-base` | `70:30` | OFF | `sha256:f37ac8a...` | `0.9167` (`0.95/0.85/0.95` \| `false`) | **`0.7333`** (`12/18`) | `0.9444` (`1.00/0.8889`) | `0.6875` | `4/4` | `0.0427` | `151.47` / `276.83 ms` (`0`) |
| 7 | `e5-base` | `75:25` | **Jina v2** | `sha256:64a5bfe...` | **`0.9500`** (`0.95/0.95/0.95` \| **`true`**) | **`0.7333`** (`12/18`) | `0.8889` (`1.00/0.7778`) | **`0.7813`** | `4/4` | **`0.5179`** | `876.02` / `1291.01 ms` (`698.35`) |
| 8 | `e5-base` | `70:30` | **Jina v2** | `sha256:42c4228...` | **`0.9500`** (`0.95/0.95/0.95` \| **`true`**) | **`0.7333`** (`12/18`) | `0.8889` (`1.00/0.7778`) | **`0.7813`** | `4/4` | **`0.5179`** | `871.77` / `1282.10 ms` (`693.63`) |

> Note on baseline shift vs [retrieval-evaluation-v2-1.md](./retrieval-evaluation-v2-1.md): Fixing the dropped `searchLexical` forwarding in `src/questions/graph.ts` enabled active BM25 fusion during graph turns, lifting `e5-small` `75:25` OFF on V2 Synthetic from `0.8333` (`41/48`) to `0.8833` (`43/48`, rescuing `v2-lg-post-edit-03`) and both OFF models on Extension V2.1 from `0.8889` (`16/18`) to `0.9444` (`17/18`, rescuing `ext-syn-bm25-03`). Meanwhile, `e5-base` OFF scored `v2-lg-flow-03` (`required: false`) at `0.5` (`large = 0.95`) while retaining `0.9167` (`44/48`) aggregate.

## Golden Dataset (`uc02-retrieval-golden-v1`) Detailed Breakdown

- **Threshold & Refresh**: Target `recallThreshold = 0.8` was not met in any of Configs 1–8 (max **`0.7813`**, short by `0.0187`); `refreshVerified = true` across all `8` configs (`post-edit-refresh` scored `1/2` = `0.50`, with `gold-edit-02` remaining missed).
- **Group, Language & Style Breakdown**:

| Config | `exact-symbol-path` (`3`) | `cross-file-flow` (`4`) | `config-arch-docs` (`4`) | `lexical-bm25-purpose` (`3`) | `post-edit` (`2`) | `EN` / `VI` | `identifier` / `paraphrase` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `e5-small` `75:25` OFF | `1.00` (`3/3`) | `0.625` (`6/9`) | `0.75` (`4/6`) | `0.50` (`2/4`) | `0.50` (`1/2`) | `0.6875` / `0.6875` | `0.80` / `0.6364` |
| `e5-small` `70:30` OFF | `1.00` (`3/3`) | `0.625` (`6/9`) | `0.75` (`4/6`) | `0.3333` (`1/4`) | `0.50` (`1/2`) | `0.6875` / `0.6250` | `0.80` / `0.5909` |
| `e5-base` `75:25` OFF | `1.00` (`3/3`) | `0.625` (`6/9`) | `0.875` (`5/6`) | `0.50` (`2/4`) | `0.50` (`1/2`) | `0.7500` / `0.6875` | `0.80` / `0.6818` |
| `e5-base` `70:30` OFF | `1.00` (`3/3`) | `0.625` (`6/9`) | `0.75` (`4/6`) | `0.50` (`2/4`) | `0.50` (`1/2`) | `0.6875` / `0.6875` | `0.80` / `0.6364` |
| **All 4 Jina ON configs** | **`1.00` (`3/3`)** | `0.625` (`6/9`) | **`1.00` (`6/6`)** | **`0.6667` (`3/4`)** | `0.50` (`1/2`) | **`0.8125` / `0.7500`** | **`0.80` / `0.7727`** |

- **Positive vs Unanswerable Top-1 Score Separation (`4/4` unanswerable refusal across all `8` configs)**:
  - **Rerank OFF (`4` configs)**: `positiveMin` (`0.8121–0.8384`) **overlaps heavily** with `unanswerableMax` (`0.8263–0.8811`), leaving only `0.0425–0.0433` mean gap (`meanGap`). For example, under `e5-small 75:25 OFF`, `gold-unans-03` scored `0.8753` (higher than `gold-flow-01` at `0.8626` and `gold-edit-02` at `0.8570`).
  - **Jina Reranker ON (`4` configs)**: Zero overlap between positive and unanswerable top-1 scores: `positiveMean = 0.5959`, `positiveMin = 0.2531` vs `unanswerableMean = 0.0780`, **`unanswerableMax = 0.1486`** (`meanGap = 0.5179`, a `~12x` wider margin). Unanswerable top-1 scores drop cleanly to `gold-unans-01 = 0.0720`, `gold-unans-02 = 0.0499`, `gold-unans-03 = 0.1486`, `gold-unans-04 = 0.0415`.

## Latency, Memory & SQLite Storage Usage

- **Query Latency (`count = 258` turns per config across 3 reps)**:
  - **Stage 1 only (OFF)**: `e5-small` `p50 = 102.58–105.59 ms` (`p95 = 184.32–189.52 ms`, `max = 200.71–213.34 ms`); `e5-base` `p50 = 151.18–151.47 ms` (`p95 = 276.83–284.30 ms`, `max = 299.94–307.79 ms`).
  - **Stage 1 + Stage 2 Jina (`ON`)**:
    - `e5-small`: `p50 = 722.70 ms` (`CE p50 = 602.61 ms`), `p95 = 1,034.18 ms`, `max = 1,239.04 ms` on `75:25`; `p50 = 762.54 ms` (`CE p50 = 620.54 ms`), `p95 = 1,178.25 ms`, `max = 1,549.43 ms` on `70:30`.
    - `e5-base`: `p50 = 876.02 ms` (`CE p50 = 698.35 ms`), `p95 = 1,291.01 ms`, `max = 1,568.07 ms` on `75:25`; `p50 = 871.77 ms` (`CE p50 = 693.63 ms`), `p95 = 1,282.10 ms`, `max = 1,541.29 ms` on `70:30`.
- **Process Peak Memory**:
  - `e5-small` matrix process: `peakRssMb = 2,573.33 MB`, `peakHeapUsedMb = 1,501.20 MB`.
  - `e5-base` matrix process: `peakRssMb = 2,109.19 MB`, `peakHeapUsedMb = 538.76 MB`.
- **Index Sync, Restart & SQLite Footprint** (persisted index reused across the 4 configs per embedding model; `v1RestartVectorWrites = 0` on all `5` tracks on both models):

| Track (`Chunks`) | `e5-small` Cold v1 / Refresh v2 (Reused) | `e5-small` DB Size | `e5-base` Cold v1 / Refresh v2 (Reused) | `e5-base` DB Size |
| --- | --- | --- | --- | --- |
| `synthetic-small` (`48`) | `2,956 ms` / `1,354 ms` (`40/48`) | `1,011,712` B (~0.96 MiB) | `3,058 ms` / `752 ms` (`40/48`) | `1,802,240` B (~1.72 MiB) |
| `synthetic-medium` (`285`) | `18,589 ms` / `1,596 ms` (`276/285`) | `5,578,752` B (~5.32 MiB) | `21,484 ms` / `814 ms` (`276/285`) | `10,223,616` B (~9.75 MiB) |
| `synthetic-large` (`886`) | `45,197 ms` / `1,549 ms` (`878/886`) | `17,203,200` B (~16.41 MiB) | `63,519 ms` / `872 ms` (`878/886`) | `31,625,216` B (~30.16 MiB) |
| `SE373-Flight-Agent` (`426`) | `11,151 ms` / `240 ms` (`414/426`) | `8,138,752` B (~7.76 MiB) | `16,018 ms` / `312 ms` (`414/426`) | `15,114,240` B (~14.41 MiB) |
| `extension-synthetic` (`89`) | `1,776 ms` / — | `1,789,952` B (~1.71 MiB) | `2,547 ms` / — | `3,248,128` B (~3.10 MiB) |

## Failure Case Analysis (Configs 1–8)

1. **V2 Synthetic — Jina completely clears all required misses (`accepted: true`, `0` failed required cases)**:
   - Without reranking, `e5-small` missed required cases `v2-md-config-02` (top-5 filled by `defrost_schedule.py` and `test_cold_chain.py` chunks) and `v2-md-post-edit-03` (`defrost_schedule.py` / `thermal.py` chunks), while `e5-base` OFF still missed `v2-md-config-02` (`medium = 0.85`). Enabling Jina lifted both cases into top-5 on both embedding models (`medium = 0.95`). Only optional (`required: false`) `v2-*-flow-03` multi-target cases remain at `0.5` across all configs.
2. **Stage 1 Bottleneck Convergence Under Jina**:
   - Under Jina ON, `e5-small` (`75:25` and `70:30`) and `e5-base` (`75:25` and `70:30`) produced **identical case-level misses and Recall@5** across V2 Synthetic (`0.9500`), V2 Real (`0.7333`), Extension V2.1 (`0.8889`), and Golden (`0.7813`, `top1ScoreSeparation` identical to 4 decimals). Once Stage 1 places the same gold chunks into the `topN = 15` candidate pool, Jina selects the identical Top-5 ordering.
3. **Observed Misses Under Jina (`v2-real-*`, `ext-real-*`, `gold-*`) grounded in `failedDiagnostics.top5`**:
   - **`v2-real-flow-01` (`0.3333`) & `ext-real-path-01` (`0`, regression vs `1.0` OFF)**: All top-5 results lie inside `exact-simple` (`v2-real-flow-01`, 5 `flight_agent/hybrid_agent.py` chunks scoring `0.6732–0.7584`) or `exact-path` (`ext-real-path-01`, 5 `flight_agent/hybrid_agent.py` chunks scoring `0.6406–0.6732`). In `ext-real-path-01`, Stage 2 Jina promoted non-gold line ranges (`118-160`, two `318-325` chunks both at `0.6681`, `106-116`, `1-17`) ahead of the gold chunk inside `exact-path`, dropping Extension V2.1 from `0.9444` to `0.8889`. Likewise, `gold-lex-03` (`0`) has `evaluation/evaluate.py:546-573` and `535-545` pinned at ranks 1–2 in `exact-simple` (`0.7263`, `0.3897`), ahead of `semantic` candidates. Note: locked runs record only Top-5 outputs, so Stage 1 candidate positions `6–15` (and whether gold spans entered `topN = 15` for `v2-real-config-02`, `ext-real-bm25-03`, `gold-flow-02`, `gold-edit-02`) are not logged directly.
   - **Prose / report distraction on `SE373-Flight-Agent`**: Across `v2-real-config-02` (`README.md` / `report/report.md` slots 1–5), `ext-real-bm25-03` (`evaluation/scenarios.py:24-32` + `report/report.md` + `tests/*` in semantic `0.8288–0.8869`), `gold-flow-02` (`report/report.md` at `0.3337`, `0.3132`), and `gold-edit-02` (up to all 5 slots from `report/report.md` scoring `0.1431–0.2531`), Jina either favored architecture prose in `report/report.md` over target implementation spans or assigned low confidence (`<= 0.3337`) when Stage 1's `topN = 15` pool lacked stronger matches. One hypothesis for `e5-base 75:25 Jina` vs `e5-small 75:25 Jina` scoring identically is that for `gold-flow-02` and `gold-edit-02`, either Stage 1 (`topN = 15`) missed the gold span or Jina's cross-encoder still ranked `report/report.md` sections higher — discriminating those hypotheses requires either logging `topN = 15` or testing a stronger Stage 2 cross-encoder (`bge-reranker-v2-m3`).
   - **Fusion sensitivity (`75:25` vs `70:30`)**: With reranking OFF, `75:25` outperformed `70:30` on Golden (`0.6875` vs `0.6563` on `e5-small`, preserving partial hit `gold-lex-02 = 0.5`; `0.7188` vs `0.6875` on `e5-base`, preserving partial hit `gold-doc-02 = 0.5`). With Jina ON, `75:25` and `70:30` tied across every Recall@5 metric (`75:25` was slightly faster on `e5-small`: `722.70 ms` vs `762.54 ms` p50).

## Next Planned Comparison & Remaining Gated Scope

- **Next Comparison (Configs 9–10, separately authorized 2026-12-03)**: Add `bge-reranker-v2-m3` support additively in `src/questions/reranker.ts` and benchmark `multilingual-e5-small` and `multilingual-e5-base` at `75:25` (`--bge-only`) across the exact same benchmarks and 3 repetitions, then compare all `10` configurations before selecting any default.
- **Gated Scope**: Final default configuration selection (`Mục 5`), `T017–T018`, `G-LIVE`, `G-QUALITY`, live LLM answer quality, held-out private admission, production numeric defaults (`384`d / `120,000 ms`), durable session persistence, and protected-branch merges remain separately gated and unverified.
