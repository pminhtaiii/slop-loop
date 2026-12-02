# UC-02 Hybrid Retrieval Evaluation Record V2.1 (`question-retrieval-benchmark/2` + `uc02-retrieval-extension-v2-1`)

- **Date**: 2026-12-02
- **Feature**: `specs/008-retrieval-augmented-generation` (`feat/rag-hybrid-retrieval-bm25-markdown` — Markdown heading chunking, 5-lane exact path/symbol ranking, Contentless SQLite FTS5 BM25)
- **Scope Tier**: Controlled retrieval-stage evaluation with real local quantized ONNX embeddings, persistent SQLite + `sqlite-vec`, and Contentless SQLite FTS5 (`content=''`, `contentless_delete=1`); no live LLM calls, scripted model decisions, and external model/repo checkouts outside workspace roots.

## Locked Pre-Measurement Provenance

- **Pre-Measurement Code Lock Commit**: `25b7247340f6ab1656852ee7a49b127d915cda78` (re-measured after CodeRabbit review hardening over initial lock `a08e4a31f5b02a14c5f3f999f92bf2250f6d2418`; 0 edits to `src/`, benchmark cases, or corpora after measurement — only scorer admission guards in `eval/questions/recall-extension-cases.ts` were tightened after Standards R2 review).
- **Baseline Reference**: `15ae2caa22914769b2c96a44d8210adf10383eab` recorded in [retrieval-evaluation-v2.md](./retrieval-evaluation-v2.md); `eval/questions/recall-v2*.ts` has empty diff vs `development`.
- **Synthetic Gate Inventory (`uc02-retrieval-benchmark-v2`, 36 cases across `small`/`medium`/`large`)**:
  - Under `multilingual-e5-small`: `sha256:ffeb6b5b761e67cb63aae48029dfa9341cdaf8bd9221dc988ede0e3b38a2f599` (bit-identical to V2 baseline)
  - Under `multilingual-e5-base`: `sha256:1b56d2cc4f96dbc989015e88e5d046b38e406fc29ce7cba10df64344fc2ef8f0` (bit-identical to V2 baseline)
- **Real Open-Source Diagnostic Inventory (`uc02-retrieval-benchmark-v2-flight-agent`, 12 cases, `diagnosticOnly: true`)**:
  - Upstream Source Pin: `https://github.com/quocthai912/SE373-Flight-Agent` @ `eb69398e0c1a3656eb4dbc93545aeba58ca3978f` (`v1Files: 20`, `4,985` LOC, `426` chunks after hierarchical Markdown heading chunking vs `380` before). Note canonical LF `git cat-file` blob loading landed in PR `#340` (`e3b8b7ed`) shifts `realInventoryDigest` cleanly from prior working-tree CRLF digests:
    - Under `multilingual-e5-small`: `sha256:3340b9e83167867672958bd8aeabc38c56188395f7571235fd14d2fd98fd9959`
    - Under `multilingual-e5-base`: `sha256:c6e86e5c7e7d8fe2792f7643f39c36325295f9ea373e3e60c2cd54f6f3fc1ad3`
- **Extension V2.1 Inventory (`uc02-retrieval-extension-v2-1`, 18 positive cases: `9` VI / `9` EN; `9` synthetic [`25` files, `89` chunks] + `9` `SE373-Flight-Agent`)**:
  - Under `multilingual-e5-small`: `sha256:8283157d5298687ee7878051e67fbfe52de112f240881ceb91ad861c0cd1c570`
  - Under `multilingual-e5-base`: `sha256:2460fc61bf7543d513e1f47b7cbd02d122827d8a8f8557b10006f6d3e72ba195`
- **Pinned External Model Artifacts**: Unchanged from [retrieval-evaluation-v2.md](./retrieval-evaluation-v2.md):
  - `multilingual-e5-small` (`384`d, `512` tokens): `multilingual-e5-small/q8/mean-pooling/1:c62025691c12fb88be5397f8514062929f0da3451b9f57f13bf53d87f2eb1d7a` (profile digest `sha256:9e973646f40b89ae0a8b8df0e626b0de31e7b1c02e9fdbd7f0a455ff2ac58178`)
  - `multilingual-e5-base` (`768`d, `512` tokens): `multilingual-e5-base/q8/mean-pooling/1:04ada866028c746f8a3da586eb112d265dc3459f1d0ac170d8d236cb3cf94bef` (profile digest `sha256:b24a75c207d7158ae5a43b266efd45732e0e5db514bfbcd7241d8e988043fa9`)
- **Upgrades Evaluated** (authorized in [decisions.md](../contracts/decisions.md)):
  1. Hierarchical ATX Markdown heading-aware chunking with ancestor breadcrumb in `embeddingInput` (`#` inside fenced code blocks ignored; compact `##` `<= 60` lines / `4,096` B / `512` tokens kept whole; `symbolName: null`, `definition: null`).
  2. 5-lane ranking (`exact-symbol-path > exact-qualified > exact-simple > exact-path > semantic`).
  3. Contentless SQLite FTS5 (`chunks_fts USING fts5(tokens, content='', contentless_delete=1, tokenize='unicode61 remove_diacritics 2')`) with multi-layer secret scrubbing and fusion `0.75 * cosine + 0.25 * ((-bm25)/(1 + (-bm25)))` when `lexicalMatches.size > 0` (cosine untouched otherwise).

## 2x2 Benchmark V2 Comparison (`Before` vs `After` x `e5-small` vs `e5-base`)

All metrics were identical across repetitions `1`, `2`, and `3` (`198` tracked query embeds per model run, `0` errors). Baseline (`Before`) values come from [retrieval-evaluation-v2.md](./retrieval-evaluation-v2.md).

| Track / Band | Chunks (`Before -> After`) | `e5-small` Before | `e5-small` After (`Hits/Gold`) | `e5-base` Before | `e5-base` After (`Hits/Gold`) | After Sync v1 / Refresh v2 (`small` / `base`) |
| --- | --- | --- | --- | --- | --- | --- |
| **`small` (synthetic)** | `48` -> `48` | `0.95` (`15/16`, `PASS`) | `0.95` (`15/16`, `PASS`) | `0.95` (`15/16`, `PASS`) | `0.95` (`15/16`, `PASS`) | `2,982 / 1,250 ms` \| `2,882 / 728 ms` |
| **`medium` (synthetic)** | `285` -> `285` | `0.70` (`12/16`, `FAIL`) | `0.70` (`12/16`, `FAIL`) | `0.80` (`13/16`, `FAIL`) | `0.80` (`13/16`, `FAIL`) | `15,584 / 1,321 ms` \| `24,177 / 826 ms` |
| **`large` (synthetic)** | `886` -> `886` | `0.85` (`14/16`, `FAIL`) | `0.85` (`14/16`, `FAIL`) | `0.90` (`15/16`, `FAIL`) | **`1.00` (`16/16`, `PASS`)** | `41,996 / 1,463 ms` \| `120,738 / 9,892 ms` |
| **Synthetic Aggregate (30+6)** | `1,219` -> `1,219` | `0.8333` (`41/48`, `false`) | `0.8333` (`41/48`, `false`) | `0.8833` (`43/48`, `false`) | **`0.9167` (`44/48`, `false`)** | — |
| **`SE373-Flight-Agent`** *(diagnostic)* | `380` -> `426` | `0.55` (`9/18`) | **`0.60` (`10/18`, `+0.05`)** | `0.8667` (`14/18`) | `0.7667` (`13/18`, `-0.10`) | `11,378 / 227 ms` \| `18,846 / 3,680 ms` |

### Key Benchmark V2 Case Movements (`Before -> After`)

- **`multilingual-e5-base` (`+0.0333` synthetic aggregate; `large` band `16/16 PASS`)**:
  - `v2-lg-config-02`: `0` (`miss`) -> **`1` (`r2`)** (lifting `large` band from `0.90 FAIL` to **`1.00 PASS`**, leaving `v2-md-config-02` as the sole required synthetic miss across all 30+6 synthetic cases).
  - `v2-sm-exact-02`: `1` (`r5`) -> `1` (`r4`); `v2-sm-config-01`: `1` (`r2`) -> `1` (`r1`).
  - `SE373-Flight-Agent`: `v2-real-flow-02` improved `r4,r1,r2` -> `r1,r2,r3` (`main.py` lifted to rank 1 via `exact-symbol-path`), while `v2-real-config-02` (`README.md:151-170`, VI multi-step query combining install + venv + run 3 agents) regressed `r4` -> `miss` because hierarchical Markdown splitting cleanly isolated `## 6` install from `## 8` run (`v2-real-flow-01` remains at `0.3333` `[miss,r5,miss]`).
- **`multilingual-e5-small` (`SE373-Flight-Agent` `+0.05`)**:
  - `v2-real-config-01`: `0.5` (`miss,r1`) -> **`1` (`r2,r1`)** (`EN` `0.5 -> 0.6`, `identifier` `0.7 -> 0.8`).
  - `v2-real-flow-02`: `r3,r2,r1` -> `r1,r3,r2` (`main.py` rank 3 -> rank 1); `v2-lg-config-02`: `r4` -> `r3`; `v2-sm-config-02`: `r2` -> `r2` (remaining required synthetic misses: `v2-md-config-02`, `v2-md-post-edit-03`, `v2-lg-post-edit-03`; real misses: `v2-real-exact-02`, `v2-real-flow-01`, `v2-real-config-02`).
- **Scoped Absence Gate (`8/8` cases across both models)**: All `confirmed-not-found` and `incomplete-must-not-say-not-found` cases passed across all repetitions.

## Locked Extension V2.1 Results (`uc02-retrieval-extension-v2-1`, 18 Positive Cases)

All metrics are identical across repetitions `1`, `2`, and `3` (`extSyntheticStats`: `25` files, `89` chunks, sync `1,784 ms` on `e5-small` and `40,537 ms` on `e5-base`).

| Group / Track | Cases | `e5-small` Recall@5 (`Hits/Gold`) | `e5-base` Recall@5 (`Hits/Gold`) |
| --- | --- | --- | --- |
| **`file-purpose` (5-lane path + symbol-path)** | `6` (`3` syn / `3` real) | **`1.0` (`6/6`)** | **`1.0` (`6/6`)** |
| **`markdown-heading-section`** | `6` (`3` syn / `3` real) | **`1.0` (`6/6`)** | **`1.0` (`6/6`)** |
| **`lexical-bm25`** | `6` (`3` syn / `3` real) | `0.6667` (`4/6`) | `0.6667` (`4/6`) |
| **`synthetic-extension` track** | `9` | `0.8889` (`8/9`) | `0.8889` (`8/9`) |
| **`real-repo-extension` track** | `9` | `0.8889` (`8/9`) | `0.8889` (`8/9`) |
| **Extension V2.1 Overall** | **`18`** | **`0.8889` (`16/18`)** | **`0.8889` (`16/18`)** |

<details>
<summary>Full 18-case Extension V2.1 scores, top lanes, and matched ranks (repetitions 1, 2, 3)</summary>

| Case ID | Group | Track | Lang | `e5-small` (`Recall` / `TopLane` / `Rank`) | `e5-base` (`Recall` / `TopLane` / `Rank`) |
| --- | --- | --- | --- | --- | --- |
| `ext-syn-path-01` | `file-purpose` | `synthetic-extension` | `vi` | `1` / `exact-path` / `r2` | `1` / `exact-path` / `r2` |
| `ext-syn-path-02` | `file-purpose` | `synthetic-extension` | `vi` | `1` / `exact-symbol-path` / `r1` | `1` / `exact-symbol-path` / `r1` |
| `ext-syn-path-03` | `file-purpose` | `synthetic-extension` | `en` | `1` / `exact-path` / `r1` | `1` / `exact-path` / `r1` |
| `ext-real-path-01` | `file-purpose` | `real-repo-extension` | `vi` | `1` / `exact-path` / `r4` | `1` / `exact-path` / `r2` |
| `ext-real-path-02` | `file-purpose` | `real-repo-extension` | `vi` | `1` / `exact-symbol-path` / `r1` | `1` / `exact-symbol-path` / `r1` |
| `ext-real-path-03` | `file-purpose` | `real-repo-extension` | `en` | `1` / `exact-path` / `r3` | `1` / `exact-path` / `r2` |
| `ext-syn-md-01` | `markdown-heading-section` | `synthetic-extension` | `en` | `1` / `semantic` / `r1` | `1` / `semantic` / `r1` |
| `ext-syn-md-02` | `markdown-heading-section` | `synthetic-extension` | `vi` | `1` / `semantic` / `r1` | `1` / `semantic` / `r1` |
| `ext-syn-md-03` | `markdown-heading-section` | `synthetic-extension` | `en` | `1` / `semantic` / `r1` | `1` / `semantic` / `r1` |
| `ext-real-md-01` | `markdown-heading-section` | `real-repo-extension` | `vi` | `1` / `semantic` / `r1` | `1` / `semantic` / `r2` |
| `ext-real-md-02` | `markdown-heading-section` | `real-repo-extension` | `en` | `1` / `semantic` / `r1` | `1` / `semantic` / `r3` |
| `ext-real-md-03` | `markdown-heading-section` | `real-repo-extension` | `vi` | `1` / `semantic` / `r1` | `1` / `semantic` / `r1` |
| `ext-syn-bm25-01` | `lexical-bm25` | `synthetic-extension` | `en` | `1` / `semantic` / `r1` | `1` / `semantic` / `r1` |
| `ext-syn-bm25-02` | `lexical-bm25` | `synthetic-extension` | `vi` | `1` / `semantic` / `r1` | `1` / `semantic` / `r1` |
| `ext-syn-bm25-03` | `lexical-bm25` | `synthetic-extension` | `en` | `0` / `semantic` / `miss` | `0` / `semantic` / `miss` |
| `ext-real-bm25-01` | `lexical-bm25` | `real-repo-extension` | `en` | `1` / `semantic` / `r1` | `1` / `semantic` / `r2` |
| `ext-real-bm25-02` | `lexical-bm25` | `real-repo-extension` | `en` | `1` / `semantic` / `r1` | `1` / `semantic` / `r1` |
| `ext-real-bm25-03` | `lexical-bm25` | `real-repo-extension` | `vi` | `0` / `semantic` / `miss` | `0` / `semantic` / `miss` |

</details>

## Persistence, Restart & Contentless FTS5 Verification

- **Restart & Incremental Refresh**: `v1RestartVectorWrites: 0` across all `5` tracks (`small`, `medium`, `large`, `SE373-Flight-Agent`, `synthetic-extension`) on both models. Incremental `v1 -> v2` refresh reused `40/48` (`small`), `276/285` (`medium`), `878/886` (`large`), and `414/426` (`SE373-Flight-Agent`) chunks in `227 ms – 9,892 ms`.
- **Zero-Raw-Text, Upgrade Path & Secret Scrubbing**: `tests/runtime/unit/question-lexical-fts.test.ts` verifies `chunks_fts` returns `NULL` for content reads (`content=''`), `staged_lexical` contains `0` rows after commit/close and post-`revoke()`, pre-FTS5 legacy SQLite generations recover cleanly via `synchronize` backfill while tampered integrity digests remain `store-unavailable`, plain prose such as `"Basic setup"` retains both lexical tokens, `extras` metadata survive `> 256`-token chunks ahead of body text, and `containsProtectedContent`, PEM blocks, JWTs, Bearer/Basic credentials, URL credentials, secret prefixes, credential literal assignments, and high-entropy opaque tokens are scrubbed before SQLite indexing.

## Experimental Analysis & Remaining Gated Scope

1. **`e5-small` vs `e5-base` under upgraded retrieval**: On Extension V2.1, `e5-small` ties `e5-base` at `0.8889` (`16/18`), hitting `6/6` on both `file-purpose` and `markdown-heading-section` because deterministic `exact-path`/`exact-symbol-path` lanes and heading breadcrumbs remove model-capacity pressure on path/section queries. However, `e5-base` still leads cleanly on Benchmark V2 cross-lingual paraphrases and multi-file code (`0.9167` vs `0.8333` synthetic; `large` `1.00 PASS` vs `0.85 FAIL`; `0.7667` vs `0.60` `SE373-Flight-Agent`).
2. **Observed remaining gaps**:
   - `v2-md-config-02`: pure Vietnamese paraphrase targeting a short 5-line English Markdown file (`docs/operations.md`) remains missed on both models.
   - `v2-real-config-02` (`e5-base`): a single multi-topic query combining install (`## 6`) and run (`## 8`) splits signal after hierarchical Markdown chunking (`r4 -> miss`).
   - `ext-syn-bm25-03` & `ext-real-bm25-03`: recorded `2/6` `lexical-bm25` misses (`0 / semantic / miss` across both models). Because this locked run retains only top-5 ranked outputs without full candidate-pool score decompositions, it does not establish the exact root cause; one hypothesis is that the `0.75` cosine weight in `0.75 * cosine + 0.25 * lex` still allows semantic distractors to outrank the gold chunk on short configuration/entry spans.
3. **Gated Scope**: Controlled retrieval Recall@5 only. `G-LIVE`, `G-QUALITY`, live LLM answer quality, held-out private admission, production numeric defaults (`384`d, `120,000 ms`), durable sessions, `T017`–`T018`, and protected-branch merges remain gated and unverified.
