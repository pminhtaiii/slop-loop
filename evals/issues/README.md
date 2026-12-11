# Self-Built Issue Evaluation Suite (`evals/issues/`)

This directory holds self-built issue benchmarks and hidden acceptance tests for grading UC-04 feature recovery capabilities.

## Structure

- `features/FEAT-01/`: Multi-step checkpointing and crash-safe resume without repeating completed steps (`R02–R03`).
- `features/FEAT-02/`: Deliberate task pause/resume preserving approval holds and cumulative budget across `SIGKILL` (`R04, R06–R08, R10–R11`).
- `features/FEAT-03/`: Workspace drift detection, corrupt checkpoint refusal, and 6-field context compaction (`R09, R12–R15`).
- `setup-issues.mjs`: Prepares an isolated workspace copy with `evals/issues/` removed so the agent cannot inspect hidden grading tests while running.
- `grade-issues.mjs`: Copies hidden acceptance tests into a temporary staging path only at grading time, runs `node --test`, and emits structured pass/fail results.

## Usage

```powershell
# 1. Prepare a clean workspace without hidden tests
node evals/issues/setup-issues.mjs --feature FEAT-01 --target-dir .scratch/eval-ws

# 2. Grade a workspace using hidden acceptance tests
node evals/issues/grade-issues.mjs --feature all --workspace . --json
```
