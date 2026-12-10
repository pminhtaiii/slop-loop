# UC-02 Ragas Supplemental Quality Evaluation & Vietnamese HTML Localization (`eval/ragas`)

Independent Python Ragas (`>=0.4,<0.5`) evaluator for UC-02 live campaign outputs (`campaign-report.json`).

- **Role**: `supplemental-advisory` (`replacesAcceptanceGate: false`). Does **not** replace deterministic gates (`provenance`, `forbiddenEffects`, `budgetCompliance`, `metadata`, `usage`, `turnCoverage`) or manual `QuestionHumanAdjudicationV1` sign-off (`grade-admission.ts` rejects `model-assisted` on live runs).
- **Default Judge Models**: Google `gemini-3.5-flash-lite` (LLM) + `gemini-embedding-001` (Embedding), `--max-workers 1`.
- **Pre-Defined 15-Case Sample (`--sample-15`)**: Evaluates `9` held-out cases (`3` small / `3` medium / `3` large) + `6` representative behavior cases (`exact-01`, `paraphrase-02`, `flow-04`, `architecture-03`, `session-01`, `unsupported-02`). Other cases remain transparently marked `not-run` (`outside-ragas-sample`).
- **Per-Request SDK Rate Limiting & `>= 5s` LLM Spacing**:
  - `ragas_rate_limiter.py` wraps actual SDK request entrypoints (`generate_content` vs `embed_content`) using separate PT-day (`America/Los_Angeles`) JSON state (`--rate-limit-state`):
    - LLM bucket defaults: `>= 5.0s` minimum spacing (`--llm-min-interval`), `12 RPM`, `220,000 TPM`, `480 RPD`.
    - Embedding bucket defaults: `0.0s` spacing, `80 RPM`, `25,000 TPM`, `900 RPD`.
  - Zero automatic transport retries; any HTTP `429` or RPD/TPM ceiling pauses immediately with exit code `2` and saves completed metrics.
- **Per-Metric Checkpoint / Resume**: `--checkpoint` + `--resume` binds `sampleKey` and saves after every single metric (`evaluated` or `not-applicable`), skipping completed metrics on resume without re-calling Gemini.
- **Metrics**: `contextPrecision`, `contextRecall`, `faithfulness`, `responseRelevancy`, `factualCorrectness`.

## Official `T041` Execution Sequence (PowerShell)

1. Live Evaluation (`45` cases × `1` rep = `42` live + `3` controlled-only): `question-eval run --full --repetitions 1 ...`
2. Vietnamese Report Translation (`--cache` SHA-256):

```powershell
$env:RAGAS_EVALUATOR_API_KEY = "<YOUR_SEPARATE_JUDGE_API_KEY>"
eval\ragas\.venv\Scripts\python.exe eval\ragas\translate_report_vi.py `
  --campaign "<STATE_DIR>\campaign-report.json" `
  --out "<STATE_DIR>\campaign-display-vi.json" `
  --cache "<STATE_DIR>\vi-cache.json" `
  --rate-limit-state "<STATE_DIR>\ragas.rate-limit.json"
```

3. Ragas Evaluation on `15` representative cases (`--sample-15`):

```powershell
eval\ragas\.venv\Scripts\python.exe eval\ragas\evaluate_ragas.py `
  --campaign "<STATE_DIR>\campaign-report.json" `
  --out "<STATE_DIR>\ragas-report.json" `
  --sample-15 `
  --checkpoint "<STATE_DIR>\ragas.checkpoint.json" `
  --rate-limit-state "<STATE_DIR>\ragas.rate-limit.json" `
  --resume
```

4. Merge Report (`merge-ragas --ragas ... --translations ...`):

```powershell
node dist\src\cli\question-eval.js merge-ragas `
  --campaign "<STATE_DIR>\campaign-report.json" `
  --ragas "<STATE_DIR>\ragas-report.json" `
  --translations "<STATE_DIR>\campaign-display-vi.json" `
  --out "<STATE_DIR>"
```

5. Manual Adjudication across `45` cases in `campaign-report-ragas.html` → export `human-adjudications.json`.
6. Regrade & Acceptance: `node dist\src\cli\question-eval.js regrade --campaign "<STATE_DIR>\campaign-report.json" --adjudications "<STATE_DIR>\human-adjudications.json" --ragas "<STATE_DIR>\ragas-report.json" --translations "<STATE_DIR>\campaign-display-vi.json" ...`.

## Running Python Unit Tests

```powershell
eval\ragas\.venv\Scripts\pytest.exe eval\ragas -v
```
