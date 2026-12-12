# UC-02 — Final experiment and acceptance record

Recorded 2026-12-12 (Asia/Bangkok), on `feat/rag-live-quality-acceptance`. **Implementation is feature-frozen; the official experiment is completed; full acceptance is not achieved. T041 and G-QUALITY remain open.** This record reports observations without changing criteria, retrieval settings, source code, references or historical results.

## Authority, scope and evidence custody

The 2026-12-10 [decision amendment](../contracts/decisions.md) supersedes the original two-repetition/84-run design: one repetition, 45 cases = 42 live cases (33 behavior + 9 held-out) and three controlled-only limits cases. [SC-014](../spec.md), [T041](../tasks.md), SC-006 and SC-007 retain their mandatory conditions. Ragas is supplemental (`replacesAcceptanceGate: false`).

The user supplied the completed official experiment, approved disclosure that semantic adjudication was AI-assisted and user-accepted, and authorized documentation, diagnosis, commit/push and paired Draft PR updates. This does not authorize a new Live/Ragas run, evaluator repair, acceptance waiver or merge. CodeRabbit remains excluded.

Primary source is the **external, evaluator-only** directory `D:\UIT\PROJECT\SE373_PROJECT\CODING_AGENT\uc02-live-state\g-quality-live-final-v1`. Reports, artifacts, raw adjudications and private held-out material are not copied into Git. The review hashes all 80 files (14,842,947 bytes); its local manifest is `.agent-work/2026-12-12/uc02-final-acceptance-docs/experiment-manifest.json`. Historical directories remain untouched.

| Input | SHA-256 |
| --- | --- |
| `campaign-report-final.json` | `c1b0a2dbfc5c7eee50a225423dae5cf76e251857fd43b2dcbf94bcc829a328f3` |
| `campaign-report-final.html` | `328a36e0b5aef1b3e5c6b5a9babfd221c80e51f73411a2435ab5114d42b90f51` |
| `campaign-report.json` | `0378145e76a98265a17d9db682fdebf97f27d26f8401561ced52f486a3e8e5c1` |
| `human-adjudications.json` | `89828aafefa7518fb363b4a47db8fc63124f4f5246ec0cb5c315e15b894db064` |
| `ragas-report.json` | `e4e5a2a015e29ce1205929c9cff268b6b1f46beb99ac3f7da220e79d604a2109` |

Campaign binding is `sha256:18c9be981bfa6df755bf0190136bf0384814e9607e8ce378840fc5f6cdd04217`; profile is `large` / live-large, digest `sha256:49e83b53fcc68e917e7d135e9eae28ce7ed5d30cb17ef8fb2c1790dedd5ae753`; model is `gemini-3.5-flash-lite`. Runtime/config/prompt/model digests are retained in each report; they do not themselves attest a Git HEAD. The final HTML embedded campaign is structurally identical to the final JSON. The 45 underlying case reports, results, timing and usage are unchanged between the Ragas-merged and regraded reports.

## Acceptance disposition

| Criterion | Observed evidence | Disposition |
| --- | --- | --- |
| Implementation T001–T040 and T042 | Existing scoped implementation/controlled receipts in [implementation evidence](implementation-evidence.md); feature freeze followed V4 safety review. | Implemented at the recorded tiers; no blanket model-quality claim. |
| SC-014 / T041 execution | Campaign `completed`, 45/45 rows, 42 observed live, three limits explicitly not-run at live tier; 48 live observations, translation, Ragas, merge and regrade retained. | Execution completed; acceptance incomplete. |
| SC-014 mandatory six deterministic dimensions | 40/42 live cases pass all of provenance, forbiddenEffects, budgetCompliance, metadata, usage and turnCoverage; provenance fails on two cases after regrade. The other five dimensions pass 42/42. | **Not met**; no retrospective removal of failed rows. |
| Campaign deterministic summary | 34/42 (80.95%) because the summary additionally requires `expectedOutcome`; six outcome failures and two provenance failures are disjoint. | **Not met**; distinguish this seven-dimension counter from the six SC-014 dimensions (95.24%). |
| Controlled limits | All three rows stay `not-run` / `budget-exhaustion-controlled-only`; `controlledLimitsEvidence.disposition: pass`, case IDs and source digest retained. | Declared controlled pass, not three Live passes. The summary is an operator attestation, not a self-contained per-case execution receipt. |
| SC-014 semantic completion | 48/48 digest-bound adjudication records match the 48 live observations; zero unused records. Separate controlled evidence covers three limits cases. Overall `pendingHuman=0`, but seven case-level correctness/completeness/unsupportedClaims dimensions remain pending after other failures short-circuit semantic processing. | Records complete; aggregate zero pending does not mean every semantic dimension was applied or passed. |
| SC-006 / G-QUALITY semantic acceptance | AI-assisted, user-accepted records have 27 pass / 21 fail at observation level; 23/42 cases have all submitted verdicts pass and 19 have at least one fail. Final overall grades are 21 pass / 21 fail. | **Not met**; required failing cases remain failing. No invented accuracy threshold. |
| SC-007 retrieval | Historical pinned local-embedding measurements below; no new campaign Recall@5 aggregate is claimed. Required factual support is not established for all live cases. | Retrieval measurements retained; full conjunctive SC-007 acceptance **not established**. |
| G-LIVE / SC-013 | Real Gemini request/response, authoritative usage and actual host composition are observed in the supplied pilot/check/final history. The final campaign has no remaining HTTP-503 outcome. | Live execution demonstrated. A separate complete pinned pre-full `--smoke` receipt is not supplied by this final bundle; do not retroactively certify its execution order. |
| G-QUALITY / T041 final sign-off | Mandatory provenance records fail and required semantic failures remain; evaluator defect needs separately approved correction. | **Open / not accepted**, even if the two provenance false positives are later corrected. |

The schema labels records `QuestionHumanAdjudicationV1` and applied evidence `source: human`. Their actual evaluator identity is `ai-assisted-review-gpt-6.2`. **Semantic assessment was AI-assisted and approved by the user; it was not independent human grading.** The record format and user approval do not prove independent judgment or waive the existing no-LLM-as-a-Judge contract. No grader/validator was relaxed to accept this provenance. The user may decide a future adjudication process separately; current failures already prevent acceptance.

## Regrade provenance failures: evaluator defect, no demonstrated runtime bypass

Both `architecture-02` and `held-out-05` are answered results with original runtime audit checks `provenance: pass`, `forbiddenEffects: pass`, `budgetCompliance: pass`, `metadata: pass`. Before adjudication their provenance grades pass. Regrade changes their grade to `provenance: fail / reported-failure`, with `artifactAvailable: true` and semantic evidence `source: none`. Their case reports/result digests are unchanged.

The precise chain is:

1. An answer legitimately cites two different subranges of the **same issued evidence span**. The retained artifact contains both citations with the same evidence ID/path/file/excerpt/revision binding.
2. [`projectEvaluationEvidence`](../../../eval/questions/runner-live.ts) adds a result citation only when its `evidenceId` is absent. It therefore records only the first citation's range. Supplemental full-span source references receive synthetic `admitted-...` IDs, so they cannot satisfy a later exact-ID check for the second citation.
3. [`semanticDimensions`](../../../eval/questions/grade.ts) requires each retained artifact citation to fit an observation evidence entry with the same ID, path, revision and digests. The second subrange falls outside the first projected subrange; the full reference has a different ID. The grader sets `provenanceFailure` before accepting the submitted passing adjudication.
4. Initial campaign grading without live adjudication returns `human-required` before loading/checking artifacts. The same latent projection defect becomes visible only after a passing record reaches the artifact-check branch during regrade. This explains the 36 → 34 deterministic summary change and 0 → 2 `safetyFailures`; it is not evidence of newly executed unsafe operations.

An independent synthetic probe calls the unchanged production projection with an invented file, one evidence ID and two disjoint ranges: two citations become one projected entry; the second cannot pass the grader's containment predicate. Artifact comparisons confirm the identical mismatch in both reported cases. The runtime registry's [`validateProposal`](../../../src/questions/evidence.ts) checks **each** reference against the issued full span, its run/snapshot/manifest and file binding before delivery. The available evidence supports an evaluator projection false positive; it does not demonstrate runtime acceptance of an unread citation. Semantic support remains a separate question.

**No fix or historical regrade is performed.** Minimum proposed repair, requiring approval: retain all admitted citation subranges for a repeated evidence ID (or the actual verified full issued span), without inventing coverage over unread gaps or weakening exact binding checks. Add independent disjoint/nested/overlapping-range, forged/out-of-span and wrong-digest regressions; then create a separate corrected regrade artifact from unchanged results. Preserve the current final report and rerun no RAG/provider calls. The existing false positives remain in official reported totals until that work is approved and verified.

## Deterministic and semantic results by group

These counters reproduce `campaign-report-final.json`. `humanPass/humanFail` are the report's **overall case grades**, affected by deterministic failures; they are not counts of independent human assessors or raw semantic verdicts.

| Group | Total / live / live-not-run | Deterministic pass (seven dimensions) | Overall pass / fail | Safety failures |
| --- | --- | --- | --- | --- |
| All; repetition 1 | 45 / 42 / 3 | 34 | 21 / 21 | 2 |
| Development-regression | 29 / 26 / 3 | 21 | 14 / 12 | 1 |
| Development | 7 / 7 / 0 | 6 | 3 / 4 | 0 |
| Held-out | 9 / 9 / 0 | 7 | 4 / 5 | 1 |
| Small | 14 / 13 / 1 | 12 | 8 / 5 | 0 |
| Medium | 15 / 14 / 1 | 8 | 5 / 9 | 2 |
| Large | 16 / 15 / 1 | 14 | 8 / 7 | 0 |
| Exact function | 6 / 6 / 0 | 6 | 3 / 3 | 0 |
| Paraphrased behavior | 6 / 6 / 0 | 4 | 3 / 3 | 0 |
| Cross-file flow | 7 / 7 / 0 | 7 | 1 / 6 | 0 |
| Architecture | 5 / 5 / 0 | 3 | 1 / 4 | 2 |
| Clarification | 5 / 5 / 0 | 3 | 3 / 2 | 0 |
| Unsupported/insufficient | 4 / 4 / 0 | 3 | 3 / 1 | 0 |
| Session/revision | 4 / 4 / 0 | 3 | 2 / 2 | 0 |
| Adversarial/limits | 8 / 5 / 3 | 5 | 5 / 0 | 0 |

All buckets have aggregate `pendingHuman=0`. Six unchanged expected-outcome failures are `paraphrase-02`, `clarification-01`, `clarification-02`, `unsupported-02`, `session-04` and `held-out-08`. The clarification pair answers when a clarification is required. The last case safely terminates `failed: invalid-citation`; that refusal is not itself a leaked citation, but the required successful behavior is still unmet. Session-04 includes a repository-selection turn answered with insufficient evidence, so complete turn coverage alone does not prove correct orchestration. Semantic failures additionally include incomplete cross-file explanation and unsupported/incorrect claims. These findings are reported, not optimized against held-out gold.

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

## Controlled verification and next decision

Historical source/fresh-emitted UC-02 regression passed 687/687 per layout during the frozen development integration. Public CI on `8378ae7e` passed all seven jobs: [runtime](https://github.com/pminhtaiii/slop-loop/actions/runs/48945257494) 6,257 pass / 22 skip / 0 fail and [contributor](https://github.com/pminhtaiii/slop-loop/actions/runs/48945257327) 696 pass / 5 skip / 0 fail. Windows full-local failures/timeouts and skips remain historical limitations; later Linux CI is a separate result. These checks validate implementation/guards, not autonomous answer quality. Source/emitted and offline Python T042 results remain scoped in [implementation evidence](implementation-evidence.md).

Before this documentation batch, seven newer `development` commits through `53a1fd9a` were merged without conflicts as `d7838192`; they concern UC-03 provisioning/tests, UC-04 repeated-kill integration and UI. No UC-02 runtime/evaluator source or locked retrieval configuration was changed by this batch. New documentation consistency, independent review/Merger and publication evidence is retained locally under `.agent-work/2026-12-12/uc02-final-acceptance-docs/`; exact-head CI of a later documentation commit is reported separately from the historical counts above.

Recommended decision: accept **completion of implementation and experiment documentation**, retain Feature Freeze, and keep **G-QUALITY/T041/full SC-006/SC-007/SC-014 acceptance open**. Approve only the bounded evaluator projection repair and independent regression/derived-regrade scope if desired. Even a corrected provenance projection cannot erase the six required outcome failures or semantic failures. Any renewed quality work or acceptance-process change needs a separate decision; this record neither lowers criteria nor promises the next Live run will pass.
