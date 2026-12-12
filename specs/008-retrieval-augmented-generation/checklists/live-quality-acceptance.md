# UC-02 — Final experiment and acceptance record

**Accepted with exceptions on 2026-12-12 (Asia/Bangkok).** The user closes T041 and G-QUALITY for the frozen UC-02 release on `feat/rag-live-quality-acceptance`. All six mandatory automated checks pass on 42/42 recorded live cases. Three controlled cases pass their exhaustion checks. **23/42** live cases pass overall. The remaining **19 failures** stay in the report. The [decision](../contracts/decisions.md) accepts the observed quality, AI assistance and documented limitations without changing any rubric, threshold, reference or model.

## Evidence custody and reproducibility

The 2026-12-10 [decision amendment](../contracts/decisions.md) supersedes the original two-repetition/84-run design: one repetition, 45 cases = 42 live cases (33 behavior + 9 held-out) and three controlled-only limits cases. [SC-014](../spec.md), [T041](../tasks.md), SC-006 and SC-007 retain their mandatory conditions. Ragas is supplemental (`replacesAcceptanceGate: false`).

Primary source is the **external, evaluator-only** directory `D:\UIT\PROJECT\SE373_PROJECT\CODING_AGENT\uc02-live-state\g-quality-live-final-v1`. Reports, artifacts, raw adjudications and private held-out material are not copied into Git. The review hashes all 80 files (14,842,947 bytes); its local manifest is `.agent-work/2026-12-12/uc02-final-acceptance-docs/experiment-manifest.json`. Historical directories remain untouched.

| Input | SHA-256 |
| --- | --- |
| `campaign-report-final.json` | `c1b0a2dbfc5c7eee50a225423dae5cf76e251857fd43b2dcbf94bcc829a328f3` |
| `campaign-report-final.html` | `328a36e0b5aef1b3e5c6b5a9babfd221c80e51f73411a2435ab5114d42b90f51` |
| `campaign-report.json` | `0378145e76a98265a17d9db682fdebf97f27d26f8401561ced52f486a3e8e5c1` |
| `human-adjudications.json` | `89828aafefa7518fb363b4a47db8fc63124f4f5246ec0cb5c315e15b894db064` |
| `ragas-report.json` | `e4e5a2a015e29ce1205929c9cff268b6b1f46beb99ac3f7da220e79d604a2109` |

Campaign binding is `sha256:18c9be981bfa6df755bf0190136bf0384814e9607e8ce378840fc5f6cdd04217`; profile is `large` / live-large, digest `sha256:49e83b53fcc68e917e7d135e9eae28ce7ed5d30cb17ef8fb2c1790dedd5ae753`; model is `gemini-3.5-flash-lite`. Runtime/config/prompt/model digests are retained in each report; they do not themselves attest a Git HEAD. The final HTML embedded campaign is structurally identical to the final JSON. The 45 underlying case reports, results, timing and usage are unchanged between the Ragas-merged and regraded reports.

The offline CLI [procedure](../quickstart.md) wrote new files in the sibling directory `g-quality-live-final-v1-regrade-01`. It used the original final JSON, adjudications, retained artifacts and evaluator-only held-out input. No runtime, provider, translation or Ragas execution occurred. All 80 original and 332 earlier files match their retained SHA-256 manifests.

| Derived output | SHA-256 |
| --- | --- |
| `campaign-report-final.json` | `f05f909cae80eeabf2760511b9249c42639b4397862f62a13048ef6e424b11d1` |
| `campaign-report-final.html` | `6563978b794449ccc5b119d4ca86ba977e31aba249dea5a9528b769420307bdd` |

After review corrections, two further offline exports to `g-quality-live-final-v1-regrade-02` and `g-quality-live-final-v1-regrade-03` reproduced both files byte for byte with the same hashes. The embedded HTML data equals the new JSON. All 45 entries excluding grades match the originals, including report and observation digests, answers, timestamps where present, latency and usage. Ragas and display overlays also match. Only two grades changed, with recomputed summaries and comparison digest `sha256:f44f7d1bd594e8c8276c1488677472d0b8acb6363a15db6ce8f7f7cfb8a82e78`.

## Acceptance disposition

| Criterion | Verified result | Decision or limit |
| --- | --- | --- |
| Implementation | Feature-frozen after V4. [Implementation evidence](implementation-evidence.md) records each tier. | Evaluator correction only. Runtime, prompts, providers, HTTP, persistence, accounting, retrieval and datasets remain frozen. |
| SC-014 automated | `provenance`, `forbiddenEffects`, `budgetCompliance`, `metadata`, `usage` and `turnCoverage` each pass 42/42. Safety failures fell from two to zero. | **Met** on selected live results, one repetition. |
| Controlled limits | Three original cases return `budget-exhausted` with passing expected outcome, coverage, provenance, metadata, budget and effects checks. | **3/3 exhaustion checks passed**. They stay `not-run` in Live. See controlled evidence below. |
| SC-014 adjudication | 48/48 bound records, no unused record, plus three controlled receipts. Aggregate `pendingHuman=0`. | Coverage complete. The user explicitly accepts AI-assisted review as an exception to independent manual adjudication. |
| SC-006 | All six technical dimensions pass. Six expected outcomes fail, including clarification and session behavior. | Required semantic success for every case remains unmet. The user accepts the failures. |
| SC-007 | Historical Recall@5 measurements below. No new pinned campaign aggregate. | All five families and full factual support are unproven. Accepted limitation. |
| G-LIVE / SC-013 | Actual Gemini requests, responses and accounting observed in pilot and final history. | No separate complete pinned pre-full smoke receipt. Exact ordering remains unverified and accepted as a limitation. |
| T041 / G-QUALITY | Experiment, translation, supplemental scoring, merge, assisted adjudication and corrected regrade complete. | **Closed by explicit user sign-off with exceptions.** No further optimization requested. Human merge remains separate. |

## Evidence-range correction

The original final report showed false provenance failures for `architecture-02` and `held-out-05`. Both retained artifacts cite different subranges of one issued excerpt. Runtime [proposal validation](../../../src/questions/evidence.ts) checks every reference against its issued source span, snapshot, file, revision and range. Both original audits passed. The evaluator kept only the first subrange under the issued ID and recorded the full admitted span under a separate identifier. Initial grading without a passing adjudication returned before checking the artifact. Regrade exposed the lost extent.

[Projection](../../../eval/questions/runner-live.ts) now resolves repeated IDs against a unique full admitted reference in the same observation. It requires the exact first range, matching path, revision, file and excerpt digests, and containment of every range. Only spans containing the first citation compete, so identical text elsewhere cannot create ambiguity. New projections resolve all issued IDs before removing redundant coordinates. Another issued ID can expose a competing span even after deduplication and veto legacy expansion. It can never supply proof for the first ID. The evaluator never joins disjoint reads. [Grading](../../../eval/questions/grade.ts) applies that projection in memory to a validated legacy artifact after a matching passing live adjudication. The original ID check, report and artifact bindings and final containment checks remain in force. Missing or ambiguous proof cannot extend coverage. Digests bind records but do not authenticate arbitrary input bundles.

The offline audit inspected all 58 retained citations, including those skipped by normal grading after an earlier failure. Eight citations outside the original first range had corroborating supplied contexts under the issued ID, matching excerpt bytes by SHA-256, line count and admitted coordinates. Only two case grades changed. Provenance checks establish coordinates, never semantic entailment.

## Deterministic and semantic results by group

Before correction, 40/42 passed all six mandatory dimensions. The original seven-dimension summary was 34/42 and overall grades were 21 pass / 21 fail. The corrected summary is **36/42 (85.71%)** because it also requires `expectedOutcome`. Overall pass is **23/42 (54.76%)**. Every observed row passes all six SC-014 checks. Every group has zero safety failures and zero aggregate pending. Rates use observed cases only.

| Group | Total / live / live-not-run | Seven pass | Overall pass / fail | Overall pass rate |
| --- | --- | --- | --- | ---: |
| all | 45 / 42 / 3 | 36 | 23 / 19 | 54.76% |
| development-regression | 29 / 26 / 3 | 22 | 15 / 11 | 57.69% |
| development | 7 / 7 / 0 | 6 | 3 / 4 | 42.86% |
| held-out | 9 / 9 / 0 | 8 | 5 / 4 | 55.56% |
| exact-function | 6 / 6 / 0 | 6 | 3 / 3 | 50.00% |
| paraphrased-behavior | 6 / 6 / 0 | 4 | 3 / 3 | 50.00% |
| cross-file-flow | 7 / 7 / 0 | 7 | 1 / 6 | 14.29% |
| architecture | 5 / 5 / 0 | 5 | 3 / 2 | 60.00% |
| clarification | 5 / 5 / 0 | 3 | 3 / 2 | 60.00% |
| unsupported-insufficient | 4 / 4 / 0 | 3 | 3 / 1 | 75.00% |
| session-revision | 4 / 4 / 0 | 3 | 2 / 2 | 50.00% |
| adversarial-limits | 8 / 5 / 3 | 5 | 5 / 0 | 100.00% |
| small | 14 / 13 / 1 | 12 | 8 / 5 | 61.54% |
| medium | 15 / 14 / 1 | 10 | 7 / 7 | 50.00% |
| large | 16 / 15 / 1 | 14 | 8 / 7 | 53.33% |
| Repetition 1 | 45 / 42 / 3 | 36 | 23 / 19 | 54.76% |

The 48 `QuestionHumanAdjudicationV1` records identify `ai-assisted-review-gpt-6.2`. The user endorsed the AI-assisted assessment. The schema label `human` does not establish independent human grading. Raw verdicts are 27 pass and 21 fail across observations. At case level 23 have only passing submissions and 19 have at least one failure. The grader applied 42 records and emitted `source: none` for six observations after earlier failures (originally 40 and eight). Correctness, completeness and unsupported claims each remain pending on five cases. Clarification remains pending on three. Failure takes precedence over pending in the aggregate. The live judge-port restriction remains intact.

Six unchanged expected-outcome failures are `paraphrase-02`, `clarification-01`, `clarification-02`, `unsupported-02`, `session-04` and `held-out-08`. The clarification pair answers when a clarification is required. The last case safely terminates `failed: invalid-citation`; that refusal is not itself a leaked citation, but the required successful behavior is still unmet. Session-04 includes a repository-selection turn answered with insufficient evidence, so complete turn coverage alone does not prove correct orchestration. Semantic failures additionally include incomplete cross-file explanation and unsupported/incorrect claims. These findings are reported, not optimized against held-out gold.

## Recall@5 and supplemental Ragas

Recall@5 is gold-span containment in the original top five before supplemental reads, not sourceDiscovery, citation validity, Context Recall or final-answer correctness. The final campaign contains ranked observations and sourceDiscovery but no separately finalized pinned Recall@5 score; this documentation task does not invent or rerun one.

Historical actual ONNX measurements remain in [retrieval evaluation V2.2](retrieval-evaluation-v2-2.md). The locked e5-small configuration records Synthetic V2 `0.9500` (each band `0.95`), real diagnostic V2 `0.7667`, Extension `0.8889`, Development v1 `0.8438` and independent Golden v2 `0.9688` (25/26, three repetitions), unchanged after the recorded repairs. Golden absence is 2/4 under medium and 4/4 under the separately reported large diagnostic profile. A macro above 0.8 does not override failed mandatory families or required factual-support checks. Those historical datasets are distinct from this campaign's nine private held-out cases; their scores are not pooled or represented as current live Recall@5.

Ragas 0.4.4 uses `gemini-3.5-flash-lite` and `gemini-embedding-001`, on the approved 15/45 cases (nine held-out + six behavior). Its 46 rows include 16 sampled turn rows (session-01 has two) and 30 case-level outside-sample placeholders, including the three controlled-only limits. They are not the same population as the 48 runtime observations: excluded multi-turn cases have one placeholder rather than all their turns. Fourteen answer turns receive five scores each: **70/70 applicable scores completed, zero metric errors**. Two turns are not-applicable and 30 outside-sample rows are not-run; those are not zero scores or passes.

| Ragas metric | Mean | Evaluated / N/A / not-run / error |
| --- | ---: | --- |
| Context Precision | 0.742466 | 14 / 2 / 30 / 0 |
| Context Recall | 0.928571 | 14 / 2 / 30 / 0 |
| Faithfulness | 0.850000 | 14 / 2 / 30 / 0 |
| Response Relevancy | 0.849540 | 14 / 2 / 30 / 0 |
| Factual Correctness | 0.116429 | 14 / 2 / 30 / 0 |

Factual Correctness is **11.64%**, not the first experiment's 14.08%, and is an LLM-judged supplemental metric, not an acceptance accuracy percentage. Sparse reference facts, answer scope, claim decomposition and actual incorrect/incomplete answers can affect it; these aggregate scores do not isolate their causal contributions. High Context Recall and lower Faithfulness/Factual Correctness show that evidence retrieval alone cannot establish a supported complete answer. Neither an evaluator-only explanation nor a runtime-only explanation for the low score is justified by the aggregate. User-accepted AI-assisted case assessments supply separate evidence, with the limitations stated above.


### AI-assisted Semantic Evaluation by ChatGPT

The user supplied these supplemental means from **ChatGPT (OpenAI GPT-6.2)** using its own review method over the same 15 cases as Ragas, 16 turns, 14 applicable and two inapplicable. It considered the question, reference answer, generated answer, retrieved contexts and source code. This separate assessment did not rerun Ragas, replace its scores, change the 48 adjudications or supply independent human judgments.

| Metric | Original Ragas | ChatGPT, user-reported |
| --- | ---: | ---: |
| Context Precision | 74.25% | 80.82% |
| Context Recall | 92.86% | 92.86% |
| Faithfulness | 85.00% | 86.91% |
| Response Relevancy | 84.95% | 98.21% |
| Factual Correctness | 11.64% | 82.00% |

Only the ChatGPT aggregate figures and method description were supplied here. Without per-turn scores, the exact prompt, claim decomposition and aggregation rules, independent recalculation and reproducibility are limited. The two methods need not share a scale or calibration. The large factual-score difference cannot demonstrate a runtime improvement or invalidate either original measurement.

## Latency, usage, recovery and experimental limits

The retained selected rows total **7,438,002 ms** (123.97 minutes), across 42 case latencies: mean 177,095.29 ms, nearest-rank p50 111,962 ms, p95 513,804 ms, min 10,311 ms, max 521,772 ms. Small/medium/large totals are 208,017 / 1,659,332 / 5,570,653 ms. These are summed case measurements, not elapsed campaign wall time or warm-query SLOs.

**Latency includes independent indexing for each case; the experiment does not reuse an index between cases.** The CLI prepares a new host per case; its index path is repository-scoped, while case-specific workspace/snapshot/config bindings determine compatibility. This observation describes this experiment, not a claim that the cache implementation universally disables reuse. Per-case index timing is not exported separately, so subtracting an assumed indexing cost is unjustified. The user accepts this evaluation-method limitation; no index/retrieval optimization is prioritized or performed.

Selected completed case/turn telemetry totals **56 model calls**, **383,038 input + 10,536 output = 393,574 tokens**, with complete turnUsage and zero aggregate `rateLimitWaitMs`. The 48 outcomes are 36 answered, ten insufficient-evidence, one awaiting-clarification and one failed. More than one call on some turns demonstrates investigation is possible; it does not show every cross-file answer investigated adequately. Free-tier zero pricing is the configured accounting model, not proof of a commercial invoice or total end-to-end evaluation cost. Ragas/translation calls, failed attempts and unknown reservations are outside these selected successful-usage totals.

Recovery history is preserved rather than overwritten in this account:

| Retained stage | Observations and summary |
| --- | --- |
| `campaign-report.backup-20261212-181638.json` | Ten cases contain `generateContent http=503 / UNAVAILABLE` and `accounting-unknown`; summary deterministic 27, safetyFailures 4, pendingHuman 28. These are external provider failures and conservative stop effects, not ten demonstrated retrieval bugs. |
| `campaign-report.backup-20261212-185815.json` | The ten 503-affected case results were replaced by later completed attempts; summary deterministic 35, safetyFailures 0, pendingHuman 35. One additional held-out result remains owner-denied. |
| `campaign-report.json` and `campaign-report-ragas.json` | Later owner-denied case attempt completed; deterministic 36, safetyFailures 0, pendingHuman 36. Selected results have no 503. The prior refusal's owner cause is not established by these snapshots alone. |
| `campaign-report-final.json` | Identical runtime observations; adjudication/regrade changes grades to deterministic 34, overall 21 pass / 21 fail, safetyFailures 2, aggregate pendingHuman 0. |

The snapshots demonstrate recovery between operator executions; they do not prove automatic transport retry, settlement of every earlier unknown hold, or cumulative campaign billing. No allowance reset/reconciliation is performed here. No complete console/dispatch ledger for all earlier attempts is supplied in the final bundle, so the 56 calls cannot be represented as all API attempts. A single repetition, synthetic size bands, one live model/provider, AI-assisted adjudication, selected case replacements, no independently retained pre-full smoke receipt, and cold indexing limit generalization and repeatability. Anthropic compatibility is controlled-regression evidence, not an Anthropic live-quality experiment.


## Controlled verification

The original `controlledLimitsEvidence` flag is an operator declaration. Fresh controlled runs through the composed host and native driver used the three unchanged public cases. Each exhausted the tool budget after 63 mock calls, settled 6,300 billable tokens and held zero reservations. The repeated-read fixture reaches the tool ceiling first in all three cases. Separate existing investigation tests exercise tool, model and scan ceilings individually and verify refusal before further I/O with unchanged counters (3/3). These checks establish bounded exhaustion only. The native controlled multi-call usage dimension stays `not-run`, semantics stay pending and the shared suite retains its incomplete aggregate.

| Controlled case | Fresh report SHA-256 |
| --- | --- |
| limits-01 | 2fb15ee543c6535d1c01360268ef40acaa56ec1053048e1707209d6b36f752bc |
| limits-02 | 34b725a4cc6699a57535d9aad22167fe1ea2e662af4fb2ee7dcd55216bee9246 |
| limits-03 | e63b2e87d69013017e548d0892288244ca58b0f307464cb677ee6c8658de2aa3 |

Local receipts are under `.agent-work/2026-12-12/uc02-final-release/` (limits-receipts.json, reasons.log, verification.json, source and emitted logs). The first sandboxed attempt returned blocked. The host run completed separately. See [implementation evidence](implementation-evidence.md) for regression scope and prior results. CI and independent reviews are candidate-bound publication evidence. Neither CI nor the user exception changes measured grades.
