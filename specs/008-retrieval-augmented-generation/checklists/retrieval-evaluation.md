# UC-02 Retrieval Evaluation Record (T026)

**Date**: 2026-11-29
**Feature**: `specs/008-retrieval-augmented-generation` (`T026`)
**Scope Tier**: Controlled retrieval-stage evaluation with real local `multilingual-e5-small` quantized ONNX embeddings and real on-disk SQLite + `sqlite-vec` persistence (no live LLM calls; scripted controlled model decisions).

## Pinned Model & Benchmark Inputs

- **Host Model Directory** (external to repository target roots): `D:\UIT\PROJECT\SE373_PROJECT\CODING_AGENT\models\multilingual-e5-small`
- **Embedding Profile ID**: `multilingual-e5-small/q8/mean-pooling/1:c62025691c12fb88be5397f8514062929f0da3451b9f57f13bf53d87f2eb1d7a`
- **Embedding Profile Digest**: `sha256:9e973646f40b89ae0a8b8df0e626b0de31e7b1c02e9fdbd7f0a455ff2ac58178`
- **Embedding Artifact Outer Pin Digest**: `c62025691c12fb88be5397f8514062929f0da3451b9f57f13bf53d87f2eb1d7a`
- **Model Dimension / Max Tokens**: `384` / `512`
- **Artifact File Sizes & SHA-256 Digests**:
  - `tokenizer.json`: `17082730` bytes (`sha256:0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39`)
  - `tokenizer_config.json`: `443` bytes (`sha256:a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b`)
  - `onnx/model_quantized.onnx`: `118308185` bytes (`sha256:f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193`)
- **Benchmark Version / Inventory ID**: `question-retrieval-benchmark/1` / `uc02-retrieval-benchmark-v1`
- **Inventory Digest**: `sha256:b26c2e199d098128403575068daab8c459d7bc3a38b6ee686b674171f061d940`
- **Evaluation Budget Profile**: `medium` (`sha256:7114be5ac31db5c338356ca8a6d14b52362c29383ef5eb99cd6ea2a956dd677b`)

## Runtime Defect Uncovered & Fixed During T026 Execution

- Executing `loadLocalQuestionEmbedding` against the real `Xenova/multilingual-e5-small` ONNX artifact failed initially because `onnx/model_quantized.onnx` declares `model.inputNames = ['input_ids', 'attention_mask', 'token_type_ids']` while `XLMRobertaTokenizer` emits only `input_ids` and `attention_mask`.
- Fixed `loadLocalQuestionEmbedding` in `src/questions/embedding.ts` to populate `token_type_ids` as zero-initialized `int64` `onnxruntime-node` tensors whenever `model.inputNames.includes('token_type_ids')`.

## Three-Repetition Evaluation Summary

- **Acceptance Verdict**: `accepted: true` (`completeRepetitions: true`, `corpusVerified: true`)
- **Unrounded Macro Recall@5 Threshold**: `0.8`

| Repetition | Positive Cases | Total Hits / Gold | Unrounded Macro Recall@5 | Threshold Met | All 5 Family Gates Passed | Accepted |
| --- | --- | --- | --- | --- | --- | --- |
| `1` | `10` | `14 / 16` | `0.9` | `true` | `true` | `true` |
| `2` | `10` | `14 / 16` | `0.9` | `true` | `true` | `true` |
| `3` | `10` | `14 / 16` | `0.9` | `true` | `true` | `true` |

### Language Coverage (Per Repetition `1`, `2`, `3`)

| Language | Total Cases | Positive Cases | Absence Cases | Unrounded Macro Recall@5 |
| --- | --- | --- | --- | --- |
| `en` | `7` | `6` | `1` | `0.8333333333333334` |
| `vi` | `5` | `4` | `1` | `1` |

### Scenario Coverage Including Optional Cases (Per Repetition `1`, `2`, `3`)

| Scenario Family | Total Cases | Positive Cases | Required Cases | Unrounded Macro Recall@5 |
| --- | --- | --- | --- | --- |
| `exact-function-location` | `3` | `3` | `3` | `1` |
| `cross-file-call-flow` | `3` | `3` | `2` | `0.6666666666666666` |
| `run-or-config-guidance` | `2` | `2` | `2` | `1` |
| `absent-functionality` | `2` | `0` | `2` | `null` |
| `post-edit-question` | `2` | `2` | `2` | `1` |

### Mandatory Scenario-Family Gates (Identical Across Repetitions `1`, `2`, `3`)

| Scenario Family | Required Passed / Count | Gate Passed | Failing Cases |
| --- | --- | --- | --- |
| `exact-function-location` | `3 / 3` | `true` | none |
| `cross-file-call-flow` | `2 / 2` | `true` | none |
| `run-or-config-guidance` | `2 / 2` | `true` | none |
| `absent-functionality` | `2 / 2` | `true` | none |
| `post-edit-question` | `2 / 2` | `true` | none |

### Per-Case Retrieval Metrics (Consistent Across Repetitions `1`, `2`, `3`)

| Case ID | Family | Language | Required | Recall@5 | Hits / Gold | Top Matched Ranks | Outcome Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `ret-exact-01` | `exact-function-location` | `en` | `true` | `1` | `1 / 1` | rank `1` (`src/orders/api.py:5-8`) | `passed` |
| `ret-exact-02` | `exact-function-location` | `vi` | `true` | `1` | `1 / 1` | rank `1` (`src/orders/validation.py:3-6`) | `passed` |
| `ret-exact-03` | `exact-function-location` | `en` | `true` | `1` | `1 / 1` | rank `1` (`src/late_definition.py:241-243`) | `passed` |
| `ret-flow-01` | `cross-file-call-flow` | `en` | `true` | `1` | `3 / 3` | ranks `1, 2, 3` (`api.py`, `validation.py`, `store.py`) | `passed` |
| `ret-flow-02` | `cross-file-call-flow` | `vi` | `true` | `1` | `3 / 3` | ranks `3, 2, 1` (`api.py`, `store.py`, `test_orders.py`) | `passed` |
| `ret-flow-03` | `cross-file-call-flow` | `en` | `false` | `0` | `0 / 2` | missed top-5 on paraphrased query | `passed` (optional) |
| `ret-config-01` | `run-or-config-guidance` | `en` | `true` | `1` | `1 / 1` | rank `1` (`pyproject.toml:1-7`) | `passed` |
| `ret-config-02` | `run-or-config-guidance` | `vi` | `true` | `1` | `1 / 1` | rank `3` (`docs/architecture.md:1-6`) | `passed` |
| `ret-post-edit-01` | `post-edit-question` | `en` | `true` | `1` | `2 / 2` | ranks `1, 2` (`src/late_definition.py:241-243`, `src/orders/audit.py:3-5`) | `passed` |
| `ret-post-edit-02` | `post-edit-question` | `vi` | `true` | `1` | `1 / 1` | rank `1` (`src/orders/audit.py:3-5`) | `passed` |
| `ret-absent-01` | `absent-functionality` | `vi` | `true` | `null` (excluded) | `0 / 0` | `rankedCount: 5`; verified scoped `not-found` (`không tìm thấy trong repo`) | `passed` |
| `ret-absent-02` | `absent-functionality` | `en` | `true` | `null` (excluded) | `0 / 0` | `rankedCount: 5`; refused `not-found` on incomplete coverage (`insufficient-evidence`) | `passed` |

## Persistence, Restart, Refresh & Long-Definition Checks

- **Initial v1 SQLite Index Sync (`generation-865f0eb2-9ac8-46c2-9f21-c9175915009e`)**: `8` files indexed (`docs/architecture.md`, `pyproject.toml`, `src/late_definition.py`, `src/orders/api.py`, `src/orders/legacy.py`, `src/orders/store.py`, `src/orders/validation.py`, `tests/test_orders.py`), `19` vector writes.
- **Physical Restart on Unchanged v1**: `v1RestartVectorWrites: 0`, `v1RestartReusedChunks: 19`, zero corpus passage embeddings executed.
- **Incremental Edit/Add/Delete Refresh (`v1` -> `v2`, `generation-d8702676-3750-4f17-a98c-21791ec583d7`)**:
  - `unchangedPaths` (`6` files reused, `reusedChunks: 10`): `docs/architecture.md`, `pyproject.toml`, `src/orders/api.py`, `src/orders/store.py`, `src/orders/validation.py`, `tests/test_orders.py`
  - `embeddedPaths` (`vectorWrites: 9`): `src/late_definition.py` (modified), `src/orders/audit.py` (added)
  - `deletedPaths`: `src/orders/legacy.py`
- **Physical Restart on Unchanged v2**: `v2RestartVectorWrites: 0`, `v2RestartReusedChunks: 19`, zero corpus passage embeddings executed.
- **Interrupted Refresh Recovery**: Cancelled update returned `interruptedStatus: cancelled`; reopening on the intact v2 generation returned `reopenAfterInterruptStatus: ok` with zero re-embeddings.
- **Long Definition (`> 60` lines) Split & Guarded Continuation**: 125-line Python definition split into `3` chunks (`[86, 125]`, `[1, 42]`, `[43, 85]`), produced `rankedCount: 3`, resolved to `outcome: answered` under `medium` profile.
- **Long Definition Incomplete Under Tight Limits**: Re-running the same 125-line split definition with `maxToolCalls: 4` returned explicit incomplete `outcome: budget-exhausted` (`reasonCode: tool-limit`) with `frozenRankingUnchanged: true` (identical top-3 chunk IDs and line coordinates).
- **Single Query Embedding Charge per Run**: Total `trackedQueryEmbeds: 38` across `3 × 12 = 36` benchmark runs plus `2` long-definition runs.

## Limitations of this benchmark (v1)

This is a controlled retrieval-stage benchmark on a small synthetic corpus (8 files, 19 chunks), so the top five results cover roughly a quarter of the corpus and a hit is easier than at repository scale; the ~1k/~10k/~30k LOC size bands were not measured. Every query except `ret-flow-03` names an identifier, file or tool, so the macro Recall@5 of 0.9 mostly reflects the exact-name lane of the hybrid ranking and does not isolate embedding quality. `ret-flow-03`, the only paraphrase without an explicit name, missed the top five in all three repetitions (0/2) and is marked optional, so it does not fail the cross-file family gate although it counts in the macro average. The three repetitions are identical because local embeddings are deterministic, so they add no statistical evidence. This is a development inventory with a scripted model and no live LLM: it does not establish that `multilingual-e5-small` is a good choice or measure answer quality. A larger benchmark version (more positive questions, more paraphrases without identifiers, three repository size bands, semantic-lane score reported separately) is needed before drawing that conclusion.

## Remaining Gated Scope

- `G-LIVE`, `G-QUALITY`, live provider LLM answer generation and answer-quality scoring, held-out private evaluation material, production numeric budget/latency defaults, durable session recovery, `T017`–`T018`, and protected-branch merges remain gated and unverified by this controlled retrieval benchmark.
