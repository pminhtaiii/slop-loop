# UC-02 Ragas Supplemental Quality Evaluation (`eval/ragas`)

Independent Python Ragas (`>=0.4,<0.5`) evaluator for UC-02 live campaign outputs (`campaign-report.json`).

- **Role**: `supplemental-advisory` (`replacesAcceptanceGate: false`). Does **not** replace deterministic gates (`provenance`, `forbiddenEffects`, `budgetCompliance`, `metadata`, `usage`, `turnCoverage`) or manual `QuestionHumanAdjudicationV1` sign-off (`grade-admission.ts` rejects `model-assisted` on live runs).
- **Metrics**: `contextPrecision`, `contextRecall`, `faithfulness`, `responseRelevancy`, `factualCorrectness`.
- **Handling rules**:
  - `not-run` cases (`limits-01..03`) remain `not-run`.
  - Clarification turns (`awaiting-clarification`) and unanswerable / non-answered turns (`insufficient-evidence`, `not-found`) become `not-applicable` rather than penalized as `0.0`.
  - Multi-turn follow-ups prepend prior turn question(s) into `user_input` and evaluate each turn with its own answer and Gemini-supplied contexts (`suppliedContexts`).

## Isolated Environment Setup

Do **not** install Python packages globally. Use `uv` (or standard `venv`) inside `eval/ragas/.venv`:

```powershell
uv venv eval\ragas\.venv --python 3.12
uv pip install --python eval\ragas\.venv\Scripts\python.exe -r eval\ragas\requirements.txt
```

## API Key Isolation

`evaluate_ragas.py` reads **only** `RAGAS_EVALUATOR_API_KEY` and ignores `GEMINI_API_KEY` / `GOOGLE_API_KEY` so the judge model uses a separate key from the UC-02 target provider.

```powershell
# Google judge (example: gemini-2.5-flash + gemini-embedding-001)
$env:RAGAS_EVALUATOR_API_KEY = "<YOUR_SEPARATE_JUDGE_API_KEY>"
eval\ragas\.venv\Scripts\python.exe eval\ragas\evaluate_ragas.py `
  --campaign <STATE_DIR>\campaign-report.json `
  --out <STATE_DIR>\ragas-report.json `
  --provider google `
  --model gemini-2.5-flash `
  --embedding-model gemini-embedding-001

# Or OpenAI judge
$env:RAGAS_EVALUATOR_API_KEY = "<YOUR_OPENAI_KEY>"
eval\ragas\.venv\Scripts\python.exe eval\ragas\evaluate_ragas.py `
  --campaign <STATE_DIR>\campaign-report.json `
  --out <STATE_DIR>\ragas-report.json `
  --provider openai `
  --model gpt-4o-mini `
  --embedding-model text-embedding-3-small
```

Dry-run offline validation (no API key or network call):

```powershell
eval\ragas\.venv\Scripts\python.exe eval\ragas\evaluate_ragas.py `
  --campaign <STATE_DIR>\campaign-report.json `
  --out <STATE_DIR>\ragas-dry-run.json `
  --dry-run
```

## Merging into UC-02 JSON + HTML Reports

```powershell
node dist\src\cli\question-eval.js merge-ragas `
  --campaign <STATE_DIR>\campaign-report.json `
  --ragas <STATE_DIR>\ragas-report.json `
  --out <STATE_DIR>
```

Or pass `--ragas <STATE_DIR>\ragas-report.json` alongside `question-eval regrade`.

## Running Python Unit Tests

```powershell
eval\ragas\.venv\Scripts\pytest.exe eval\ragas\test_evaluate_ragas.py
```
