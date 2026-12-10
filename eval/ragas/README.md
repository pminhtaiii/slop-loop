# UC-02 Ragas Supplemental Quality Evaluation & Vietnamese HTML Localization (`eval/ragas`)

Independent Python Ragas (`>=0.4,<0.5`) evaluator for UC-02 live campaign outputs (`campaign-report.json`).

- **Role**: `supplemental-advisory` (`replacesAcceptanceGate: false`). Does **not** replace deterministic gates (`provenance`, `forbiddenEffects`, `budgetCompliance`, `metadata`, `usage`, `turnCoverage`) or manual `QuestionHumanAdjudicationV1` sign-off (`grade-admission.ts` rejects `model-assisted` on live runs).
- **Default Judge Models**: Google `gemini-3.5-flash-lite` (LLM) + `gemini-embedding-001` (Embedding), `--max-workers 1`.
- **Per-Request SDK Rate Limiting & Separate Embedding Quota**:
  - `ragas_rate_limiter.py` wraps actual SDK request entrypoints (`generate_content` vs `embed_content`) using separate quota buckets persisted in PT-day (`America/Los_Angeles`) JSON state (`--rate-limit-state`):
    - LLM bucket defaults: `12 RPM`, `220,000 TPM`, `480 RPD`.
    - Embedding bucket defaults: `80 RPM`, `25,000 TPM`, `900 RPD`.
  - Zero automatic transport retries; any HTTP `429` or RPD/TPM ceiling pauses immediately with exit code `2` and saves completed metrics.
- **Per-Metric Checkpoint / Resume**: `--checkpoint` + `--resume` saves after every single metric (`evaluated` or `not-applicable`), skipping completed metrics on resume without re-calling Gemini.
- **Metrics**: `contextPrecision`, `contextRecall`, `faithfulness`, `responseRelevancy`, `factualCorrectness`.

## Isolated Environment Setup

Do **not** install Python packages globally:

```powershell
uv venv eval\ragas\.venv --python 3.12
uv pip install --python eval\ragas\.venv\Scripts\python.exe -r eval\ragas\requirements.txt
```

## API Key Isolation & Running Ragas

Reads **only** `RAGAS_EVALUATOR_API_KEY` (ignores `GEMINI_API_KEY` / `GOOGLE_API_KEY`):

```powershell
$env:RAGAS_EVALUATOR_API_KEY = "<YOUR_SEPARATE_JUDGE_API_KEY>"
eval\ragas\.venv\Scripts\python.exe eval\ragas\evaluate_ragas.py `
  --campaign "<STATE_DIR>\campaign-report.json" `
  --out "<STATE_DIR>\ragas-report.json" `
  --checkpoint "<STATE_DIR>\ragas.checkpoint.json" `
  --rate-limit-state "<STATE_DIR>\ragas.rate-limit.json" `
  --resume
```

(On exit code `2`, re-run the exact same command with `--resume` after quota resets.)

## Low-Resource Vietnamese Display Translation (`translate_report_vi.py`)

Translates unique display strings (`questions`, `expectedFacts`, `acceptableUncertainty`, `sanitizedAnswer`, `claims`) with a persistent SHA-256 cache (`--cache`) so original grading data stays untouched:

```powershell
$env:RAGAS_EVALUATOR_API_KEY = "<YOUR_SEPARATE_JUDGE_API_KEY>"
eval\ragas\.venv\Scripts\python.exe eval\ragas\translate_report_vi.py `
  --campaign "<STATE_DIR>\campaign-report.json" `
  --out "<STATE_DIR>\campaign-display-vi.json" `
  --cache "<STATE_DIR>\vi-cache.json" `
  --rate-limit-state "<STATE_DIR>\ragas.rate-limit.json"
```

Dry-run offline validation (no API key or network):

```powershell
eval\ragas\.venv\Scripts\python.exe eval\ragas\evaluate_ragas.py --campaign "<STATE_DIR>\campaign-report.json" --out "<STATE_DIR>\ragas-dry.json" --dry-run
eval\ragas\.venv\Scripts\python.exe eval\ragas\translate_report_vi.py --campaign "<STATE_DIR>\campaign-report.json" --out "<STATE_DIR>\vi-dry.json" --dry-run
```

## Merging into Vietnamese HTML + JSON Reports

```powershell
node dist\src\cli\question-eval.js merge-ragas `
  --campaign "<STATE_DIR>\campaign-report.json" `
  --ragas "<STATE_DIR>\ragas-report.json" `
  --translations "<STATE_DIR>\campaign-display-vi.json" `
  --out "<STATE_DIR>"
```

(Also supported on `question-eval regrade --ragas ... --translations ...`.)

## Running Python Unit Tests

```powershell
eval\ragas\.venv\Scripts\pytest.exe eval\ragas\test_evaluate_ragas.py -v
```
