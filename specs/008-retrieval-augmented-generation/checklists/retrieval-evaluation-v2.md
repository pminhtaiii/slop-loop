# UC-02 Retrieval Evaluation Record V2 (`question-retrieval-benchmark/2`)

- **Date**: 2026-12-01
- **Feature**: `specs/008-retrieval-augmented-generation` (`T026` Benchmark V2 multi-band & model comparison release)
- **Scope Tier**: Controlled retrieval-stage evaluation with real local quantized ONNX embeddings and real on-disk SQLite + `sqlite-vec` persistence (no live LLM calls; scripted controlled model decisions; host-provisioned model and real-repository checkouts stored outside workspace roots).

## Locked Pre-Measurement Provenance

- **Pre-Measurement Inventory Lock Commit**: `15ae2caa22914769b2c96a44d8210adf10383eab` (0 edits to any case query, gold span, corpus snapshot, or `required` label occurred after measurement began).
- **768-Dim & CPU Index Deadline Authorization Commits**: `95a7914` (`768`-dim contract/admission + `multilingual-e5-base` loader), `eb1ec7d` (`1,200,000 ms` `maxIndexDeadlineMs` contract ceiling for offline CPU indexing; default fixture profiles unchanged at `384` dims and `120,000 ms`).
- **Benchmark Version**: `question-retrieval-benchmark/2`
- **Synthetic Gate Inventory (`uc02-retrieval-benchmark-v2`, 36 cases across `small`/`medium`/`large`)**:
  - Under `multilingual-e5-small`: `sha256:ffeb6b5b761e67cb63aae48029dfa9341cdaf8bd9221dc988ede0e3b38a2f599`
  - Under `multilingual-e5-base`: `sha256:1b56d2cc4f96dbc989015e88e5d046b38e406fc29ce7cba10df64344fc2ef8f0`
- **Real Open-Source Diagnostic Inventory (`uc02-retrieval-benchmark-v2-flight-agent`, 12 cases, `diagnosticOnly: true`)**:
  - Upstream Source Pin: `https://github.com/quocthai912/SE373-Flight-Agent` @ `eb69398e0c1a3656eb4dbc93545aeba58ca3978f` (`v1Files: 20`, `4,985` LOC, `380` chunks; excludes protected `.env.example`, `.gitignore`, empty 0-byte `__init__.py`, and NUL-bearing `evaluation/results.json`)
  - Under `multilingual-e5-small`: `sha256:8cbeb2f33527c0d22c043b5f34f1639c853b2b7b779cafb2f22638f03ffaec5f`
  - Under `multilingual-e5-base`: `sha256:4976d97c4d4cc3eadffd012895bdc946711e4c2f937784273d5a705e60ca6145`
- **Per-Turn Budget Profile**: `medium` (`maxToolCalls: 36`, `maxScannedFiles: 500`, `maxFiles: 2000`, `maxChunks: 20000`; `maxVectorDimensions` set to `384` for `e5-small` and `768` for `e5-base`).
- **Chunking & Ranking Lane**: Unchanged `60`-line / `4,096`-byte / `512`-token guarded chunker; Hybrid Search (`exact-qualified` -> `exact-simple` -> `semantic` cosine) evaluated (semantic-only lane omitted by user decision).

## Pinned Model Artifacts (External Host Storage)

| Property | `multilingual-e5-small` (Primary, 384d) | `multilingual-e5-base` (Fallback, 768d) |
| --- | --- | --- |
| **Embedding Profile ID** | `multilingual-e5-small/q8/mean-pooling/1:c62025691c12fb88be5397f8514062929f0da3451b9f57f13bf53d87f2eb1d7a` | `multilingual-e5-base/q8/mean-pooling/1:04ada866028c746f8a3da586eb112d265dc3459f1d0ac170d8d236cb3cf94bef` |
| **Profile Digest** | `sha256:9e973646f40b89ae0a8b8df0e626b0de31e7b1c02e9fdbd7f0a455ff2ac58178` | `sha256:b24a75c207d7158ae5a43b266efd45732e0e5db5514bfbcd7241d8e988043fa9` |
| **Outer Artifact Digest** | `c62025691c12fb88be5397f8514062929f0da3451b9f57f13bf53d87f2eb1d7a` | `04ada866028c746f8a3da586eb112d265dc3459f1d0ac170d8d236cb3cf94bef` |
| **Dimension / Max Tokens** | `384` / `512` | `768` / `512` |
| `tokenizer.json` | `17,082,730` B (`sha256:0b44a9d7...df4c39`) | `17,082,660` B (`sha256:62c24cdc...b75626`) |
| `tokenizer_config.json` | `443` B (`sha256:a1d6bc87...53425b`) | `418` B (`sha256:efb5c0d0...16da15`) |
| `onnx/model_quantized.onnx` | `118,308,185` B (`sha256:f80102d3...98c193`) | `278,647,662` B (`sha256:df7a9a29...7fac94`) |

## Side-by-Side Comparison (`multilingual-e5-small` vs `multilingual-e5-base`)

All metrics were identical across all `3` repetitions (`[1, 2, 3]`, deterministic ONNX CPU inference, `144` tracked query embeddings per model run, `0` skipped or errored runs). Option B requires every synthetic band independently to achieve `Macro Recall@5 >= 0.8` AND pass all `5` mandatory scenario-family gates across all `3` repetitions.

| Track / Band | Size (`Files / LOC / Chunks`) | `e5-small` Recall@5 (`Hits/Gold`) | `e5-small` Sync v1 / Refresh v2 | `e5-base` Recall@5 (`Hits/Gold`) | `e5-base` Sync v1 / Refresh v2 | Option-B Status (`e5-small` -> `e5-base`) |
| --- | --- | --- | --- | --- | --- | --- |
| **`small` (synthetic)** | `18` / `1,038` / `48` | `0.95` (`15 / 16`) | `3,090 ms` / `1,356 ms` | `0.95` (`15 / 16`) | `2,944 ms` / `709 ms` | `PASS` -> `PASS` |
| **`medium` (synthetic)** | `46` / `10,297` / `285` | `0.70` (`12 / 16`) | `18,165 ms` / `1,379 ms` | `0.80` (`13 / 16`) | `25,237 ms` / `786 ms` | `FAIL` (`<0.8`, 2 families) -> `FAIL` (`v2-md-config-02`) |
| **`large` (synthetic)** | `132` / `30,111` / `886` | `0.85` (`14 / 16`) | `49,076 ms` / `1,574 ms` | `0.90` (`15 / 16`) | `224,647 ms` / `851 ms` | `FAIL` (`v2-lg-post-edit-03`) -> `FAIL` (`v2-lg-config-02`) |
| **Synthetic Aggregate (30+6)** | `196` / `41,446` / `1,219` | `0.8333333333333334` (`41 / 48`) | — | `0.8833333333333333` (`43 / 48`) | — | `accepted: false` -> `accepted: false` |
| **`SE373-Flight-Agent` (`diagnosticOnly`)** | `20` / `4,985` / `380` | `0.55` (`9 / 18`) | `17,008 ms` / `232 ms` | `0.8666666666666668` (`14 / 18`) | `17,271 ms` / `292 ms` | Diagnostic (`4 req fail` -> `1 req fail`: `v2-real-flow-01`) |

### Language & Query-Style Breakdown (Per Repetition `1`, `2`, `3`)

| Track / Band | `e5-small` `EN / VI` Recall@5 | `e5-base` `EN / VI` Recall@5 | `e5-small` `identifier / paraphrase` | `e5-base` `identifier / paraphrase` |
| --- | --- | --- | --- | --- |
| **`small`** | `0.9` / `1` | `0.9` / `1` | `1` / `0.9` | `1` / `0.9` |
| **`medium`** | `0.8` / `0.6` | `0.8` / `0.8` | `1` / `0.4` | `1` / `0.6` |
| **`large`** | `0.9` / `0.8` | `1` / `0.8` | `1` / `0.7` | `1` / `0.8` |
| **`SE373-Flight-Agent`** *(diagnostic)* | `0.5` / `0.6` | `0.7333333333333333` / `1` | `0.7` / `0.4` | `0.8666666666666666` / `0.8666666666666666` |

## Family Gates & Per-Case Breakdown (Identical Across Repetitions `1`, `2`, `3`)

- **Confirmed improvements from `e5-small` to `e5-base`**:
  - All `12/12` `post-edit-question` cases passed under `e5-base` (fixing both `v2-md-post-edit-03` `0 -> 1` and `v2-lg-post-edit-03` `0 -> 1`).
  - `SE373-Flight-Agent` Macro Recall@5 jumped `+0.3167` (`0.55 -> 0.8667`), reaching `1.0` across all `5` Vietnamese queries (`v2-real-exact-02` `0 -> 1` rank 1, `v2-real-config-02` `0 -> 1` rank 4) and recovering `v2-real-config-01` (`0.5 -> 1`).
  - `v2-lg-flow-03` (optional English paraphrase across `886` chunks) improved from `0.5` (`1/2`) to `1.0` (`2/2`, ranks `3, 4`).
- **Remaining required misses under `e5-base`**:
  - Synthetic gate: `v2-md-config-02` (`0/1`, VI pure paraphrase targeting 5-line `docs/operations.md`), `v2-lg-config-02` (`0/1`, VI pure paraphrase targeting 5-line `docs/customs_runbook.md`). Both `small`, `medium`, and `large` nevertheless achieved `Macro Recall@5 >= 0.80` (`0.95`, `0.80`, `0.90`).
  - Real repo diagnostic (`SE373-Flight-Agent`): `v2-real-flow-01` (`1/3`, EN multi-span query needing 3 separate chunks in top-5 simultaneously; also optional `v2-real-flow-03` scored `1/3` vs `0/3` on `e5-small`).
- **Scoped Absence Gate (`8/8` cases across both models)**:
  - All `4` `confirmed-not-found` cases verified complete zero-match scans (`not-found`) and all `4` `incomplete-must-not-say-not-found` cases refused `not-found` (`insufficient-evidence`) under both models.

<details>
<summary>Full 48-case per-case scores (repetitions 1, 2, 3)</summary>

| Case ID | Family | Lang | Style | Req | `e5-small` Recall@5 (`Ranks`) | `e5-base` Recall@5 (`Ranks`) |
| --- | --- | --- | --- | --- | --- | --- |
| `v2-sm-exact-01` | `exact-function-location` | `en` | `identifier` | `true` | `1` (`r1`) | `1` (`r1`) |
| `v2-sm-exact-02` | `exact-function-location` | `vi` | `paraphrase` | `true` | `1` (`r5`) | `1` (`r5`) |
| `v2-sm-flow-01` | `cross-file-call-flow` | `en` | `identifier` | `true` | `1` (`r1,r3,r2`) | `1` (`r1,r2,r3`) |
| `v2-sm-flow-02` | `cross-file-call-flow` | `vi` | `identifier` | `true` | `1` (`r2,r3,r1`) | `1` (`r2,r3,r1`) |
| `v2-sm-flow-03` | `cross-file-call-flow` | `en` | `paraphrase` | `false` | `0.5` (`miss,r2`) | `0.5` (`miss,r1`) |
| `v2-sm-config-01` | `run-or-config-guidance` | `en` | `identifier` | `true` | `1` (`r1`) | `1` (`r2`) |
| `v2-sm-config-02` | `run-or-config-guidance` | `vi` | `paraphrase` | `true` | `1` (`r2`) | `1` (`r1`) |
| `v2-sm-post-edit-01` | `post-edit-question` | `en` | `paraphrase` | `true` | `1` (`r1`) | `1` (`r1`) |
| `v2-sm-post-edit-02` | `post-edit-question` | `vi` | `identifier` | `true` | `1` (`r1,r2`) | `1` (`r1,r2`) |
| `v2-sm-post-edit-03` | `post-edit-question` | `vi` | `paraphrase` | `true` | `1` (`r5`) | `1` (`r1`) |
| `v2-sm-absent-01` | `absent-functionality` | `vi` | `identifier` | `true` | `null` (`verified`) | `null` (`verified`) |
| `v2-sm-absent-02` | `absent-functionality` | `en` | `identifier` | `true` | `null` (`verified`) | `null` (`verified`) |
| `v2-md-exact-01` | `exact-function-location` | `en` | `identifier` | `true` | `1` (`r1`) | `1` (`r1`) |
| `v2-md-exact-02` | `exact-function-location` | `vi` | `paraphrase` | `true` | `1` (`r5`) | `1` (`r3`) |
| `v2-md-flow-01` | `cross-file-call-flow` | `en` | `identifier` | `true` | `1` (`r1,r3,r2`) | `1` (`r1,r3,r2`) |
| `v2-md-flow-02` | `cross-file-call-flow` | `vi` | `identifier` | `true` | `1` (`r2,r3,r1`) | `1` (`r3,r2,r1`) |
| `v2-md-flow-03` | `cross-file-call-flow` | `en` | `paraphrase` | `false` | `0` (`miss,miss`) | `0` (`miss,miss`) |
| `v2-md-config-01` | `run-or-config-guidance` | `en` | `identifier` | `true` | `1` (`r1`) | `1` (`r1`) |
| `v2-md-config-02` | `run-or-config-guidance` | `vi` | `paraphrase` | `true` | `0` (`miss`) | `0` (`miss`) |
| `v2-md-post-edit-01` | `post-edit-question` | `en` | `paraphrase` | `true` | `1` (`r1`) | `1` (`r1`) |
| `v2-md-post-edit-02` | `post-edit-question` | `vi` | `identifier` | `true` | `1` (`r2,r1`) | `1` (`r1,r2`) |
| `v2-md-post-edit-03` | `post-edit-question` | `vi` | `paraphrase` | `true` | `0` (`miss`) | `1` (`r5`) |
| `v2-md-absent-01` | `absent-functionality` | `vi` | `identifier` | `true` | `null` (`verified`) | `null` (`verified`) |
| `v2-md-absent-02` | `absent-functionality` | `en` | `identifier` | `true` | `null` (`verified`) | `null` (`verified`) |
| `v2-lg-exact-01` | `exact-function-location` | `en` | `identifier` | `true` | `1` (`r1`) | `1` (`r1`) |
| `v2-lg-exact-02` | `exact-function-location` | `vi` | `paraphrase` | `true` | `1` (`r1`) | `1` (`r1`) |
| `v2-lg-flow-01` | `cross-file-call-flow` | `en` | `identifier` | `true` | `1` (`r1,r3,r2`) | `1` (`r1,r2,r3`) |
| `v2-lg-flow-02` | `cross-file-call-flow` | `vi` | `identifier` | `true` | `1` (`r2,r3,r1`) | `1` (`r3,r2,r1`) |
| `v2-lg-flow-03` | `cross-file-call-flow` | `en` | `paraphrase` | `false` | `0.5` (`r1,miss`) | `1` (`r3,r4`) |
| `v2-lg-config-01` | `run-or-config-guidance` | `en` | `identifier` | `true` | `1` (`r1`) | `1` (`r1`) |
| `v2-lg-config-02` | `run-or-config-guidance` | `vi` | `paraphrase` | `true` | `1` (`r4`) | `0` (`miss`) |
| `v2-lg-post-edit-01` | `post-edit-question` | `en` | `paraphrase` | `true` | `1` (`r1`) | `1` (`r1`) |
| `v2-lg-post-edit-02` | `post-edit-question` | `vi` | `identifier` | `true` | `1` (`r1,r2`) | `1` (`r1,r2`) |
| `v2-lg-post-edit-03` | `post-edit-question` | `vi` | `paraphrase` | `true` | `0` (`miss`) | `1` (`r1`) |
| `v2-lg-absent-01` | `absent-functionality` | `vi` | `identifier` | `true` | `null` (`verified`) | `null` (`verified`) |
| `v2-lg-absent-02` | `absent-functionality` | `en` | `identifier` | `true` | `null` (`verified`) | `null` (`verified`) |
| `v2-real-exact-01` | `exact-function-location` | `en` | `identifier` | `true` | `1` (`r2`) | `1` (`r3`) |
| `v2-real-exact-02` | `exact-function-location` | `vi` | `paraphrase` | `true` | `0` (`miss`) | `1` (`r1`) |
| `v2-real-flow-01` | `cross-file-call-flow` | `en` | `identifier` | `true` | `0` (`miss,miss,miss`) | `0.3333` (`miss,r5,miss`) |
| `v2-real-flow-02` | `cross-file-call-flow` | `vi` | `identifier` | `true` | `1` (`r3,r2,r1`) | `1` (`r4,r1,r2`) |
| `v2-real-flow-03` | `cross-file-call-flow` | `en` | `paraphrase` | `false` | `0` (`miss,miss,miss`) | `0.3333` (`miss,miss,r2`) |
| `v2-real-config-01` | `run-or-config-guidance` | `en` | `identifier` | `true` | `0.5` (`miss,r1`) | `1` (`r2,r1`) |
| `v2-real-config-02` | `run-or-config-guidance` | `vi` | `paraphrase` | `true` | `0` (`miss`) | `1` (`r4`) |
| `v2-real-post-edit-01` | `post-edit-question` | `en` | `paraphrase` | `true` | `1` (`r1`) | `1` (`r1`) |
| `v2-real-post-edit-02` | `post-edit-question` | `vi` | `identifier` | `true` | `1` (`r1,r2`) | `1` (`r2,r1`) |
| `v2-real-post-edit-03` | `post-edit-question` | `vi` | `paraphrase` | `true` | `1` (`r2`) | `1` (`r1`) |
| `v2-real-absent-01` | `absent-functionality` | `vi` | `identifier` | `true` | `null` (`verified`) | `null` (`verified`) |
| `v2-real-absent-02` | `absent-functionality` | `en` | `identifier` | `true` | `null` (`verified`) | `null` (`verified`) |

</details>

## Persistence, Restart & Incremental Refresh Verification

- Both `e5-small` and `e5-base` verified `0` vector writes on physical SQLite reopen (`v1RestartVectorWrites: 0`) across all `4` tracks (`48`, `285`, `886`, and `380` chunks reused verbatim).
- Incremental `v1 -> v2` refresh reused `40/48` (`small`), `276/285` (`medium`), `878/886` (`large`), and `368` unchanged chunks (`flight-agent`), re-embedding only the `2` changed/added paths and deleting `1` removed path in `232 ms – 1,574 ms`.

## Experimental Conclusion & Follow-Up Plan

1. **Embedding selection**: `multilingual-e5-base` (`768` dims) substantially outperforms `multilingual-e5-small` (`384` dims), improving aggregate `SE373-Flight-Agent` Macro Recall@5 by `+0.3167` (`0.55 -> 0.8667`) and lifting all `5` Vietnamese queries on `SE373-Flight-Agent` (covering both identifier and paraphrase cases) from `0.6` to `1.0`, while meeting `Macro Recall@5 >= 0.8` across all `4` repositories (`0.95 / 0.80 / 0.90 / 0.8667`).
2. **CPU cold-index trade-off**: Cold CPU indexing of `886` chunks (`~30k` LOC) with `e5-base` took `224,647 ms` (`3.7` min) vs `49,076 ms` for `e5-small` (`4.6x` slower), while incremental `2`-file refresh stayed `< 1s` (`851 ms`).
3. **Identified retrieval bottlenecks for a separate follow-up branch**: Both remaining required synthetic misses (`v2-md-config-02`, `v2-lg-config-02`) are pure-Vietnamese queries targeting short English Markdown docs (`docs/operations.md`, `docs/customs_runbook.md`, 5 lines each — not chunk-split) buried among `285–886` Python chunks. A dedicated follow-up release should evaluate (a) heading-aware Markdown chunking (`#`, `##`, `###`) for multi-section docs like `README.md`/`report.md`, (b) an exact filename lookup lane (supporting file-purpose questions), and (c) lightweight SQLite FTS5/BM25 lexical scoring alongside `e5-base`, re-measured cleanly against this locked `15ae2ca` benchmark baseline.

## Limitations & Remaining Gated Scope

- This benchmark evaluates controlled retrieval-stage Recall@5 with a scripted model and development inventory; the `3` repetitions add zero statistical variance because local ONNX inference is deterministic.
- `G-LIVE`, `G-QUALITY`, live provider LLM answer generation and answer-quality scoring, held-out private evaluation material, production numeric budget/latency defaults, durable session recovery, `T017`–`T018`, and protected-branch merges remain gated and unverified.
