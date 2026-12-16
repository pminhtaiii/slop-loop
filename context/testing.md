# Contributor Testing Guidance

This document describes current contributor testing guidance and the helper tests present in this repository. It is not the complete verification specification for the planned slop-loop runtime; see [the target verification matrices](../docs/progress-checker-matrices.md).

Recorded run results — dates, revisions, pass counts and remaining gaps — belong in the [implementation status ledger](progress_checker.md). This page states what to test and which command exercises it; it is not a log. A result recorded here or there describes the revision it was pinned to and does not establish current readiness.

Use the repository's established test and quality commands. Read `AGENTS.md`, project documentation, and the feature plan for applicable requirements; do not assume a test framework or invent project-wide commands.

UC-02 evaluation harness:

UC-02: `node --test "tests/runtime/integration/question*.test.ts" tests/runtime/unit/question-{config,rate-limiter,result-display}.test.ts`, fresh `dist/` and offline `eval/ragas/.venv/Scripts/pytest.exe eval/ragas`. T041 accepted with exceptions. Verify repeated IDs against one admitted span and reject gaps, stale digests and ambiguous spans. Unset API keys for controlled checks; no new Live/Ragas without release. [Acceptance](../specs/008-retrieval-augmented-generation/checklists/live-quality-acceptance.md) separates scores, provenance correction, AI-assisted assessment and indexing latency.

Run `node --test tests/runtime/contract/questions.test.ts tests/runtime/integration/question-{runtime,protocol-recovery,structured-output}.test.ts tests/runtime/unit/question*.test.ts` and fresh emitted tests. Check bounds, captured inputs, required navigation, source labels/citations, deadlines and settlement. Navigation must expose entries before cursors and reject forged continuations. Both providers retain strict decisions, explicit recovery and usage; no automatic retries. Cover all decision variants, required/optional fields, closed schemas, count/generate parity, stale config refusal and Gemini projection without array maxima. Host byte/path/range/array/authority checks remain strict. Preserve cancellation, clarification and canary isolation. Controlled checks cannot certify Live grammar acceptance or model quality; partial coverage cannot prove absence.

UC-02 active-session follow-ups:

Run `node --test tests/runtime/unit/question-session.test.ts tests/runtime/unit/question-budget.test.ts tests/runtime/integration/question-runtime.test.ts tests/runtime/unit/question-evidence.test.ts tests/runtime/contract/questions.test.ts` and freshly built `dist/` counterparts. Exercise exact task/turn/clarification references, busy refusal with zero effects, mandatory intent/constraint projection and charged compaction, nested accessor/binding snapshots and preparation re-entry, compaction/switch exclusion, configured context-byte admission and assembled UTF-8 question boundaries, host expiry and caller abort/deadline boundaries, same-run citation issuance after guarded continuation reads, explicit drift rebind retaining cumulative counters, corrupt immutable snapshot bytes, and repository switching with unknown reservation holds. Inspect returned results and ledger effects separately; late responses cannot grant source authority or resolve held accounting. These checks are controlled-tier and establish neither durable session recovery nor real-model quality.

UC-02 question investigation:

Run `node --test tests/runtime/contract/questions.test.ts tests/runtime/integration/question-runtime.test.ts tests/runtime/unit/question-fixtures.test.ts tests/runtime/unit/question-evidence.test.ts tests/runtime/unit/question-budget.test.ts`, then fresh emitted counterparts. Check exact request/context bounds, captured plain inputs, newest fitting evidence with stable issuance order, synchronous per-candidate/tokenizer deadlines, public compilation exceptions, settlement-versus-epoch precedence and actual pre-send task-clock expiry. Guarded navigation tests must reach every undisplayed directory/search entry before following adapter cursors, preserve full-page cursors, reject wrong-scope/forged/replayed continuations and measure logarithmic escaped-prefix fitting. Also retain issued citations, final result/binding limits, simultaneous abort/deadline ledger closure, clarification quiescence using `sendAttempts`, canary/injection isolation and existing domain counters. Use controlled clocks and distinguish zero dispatch from genuine uncertain provider work. Scripts establish controlled behavior only; semantic quality/live composition remain gated. Partial coverage cannot prove absence.

UC-06 contract validation:

Run source and emitted suites in [UC-06 quickstart](../specs/009-reviewer-agent/quickstart.md); include shared-ingress regressions when changed. Opt-in real T011/T012 require `UC06_RUN_REAL_INTEGRATION=1` / `UC06_RUN_REAL_QUALITY=1`, Docker (`uc03-pytest:real-tier`, `docker:29-dind`), `UC03_REAL_TIER_PROFILE` (`openai/gpt-oss-120b`), and `ANTHROPIC_API_KEY`; see [tasks](../specs/009-reviewer-agent/tasks.md). UC-04 recovery/restart/benchmark (run source, rebuild, emitted):

```powershell
node --test tests/runtime/uc04/recovery.test.ts tests/runtime/uc04/restart.test.ts tests/runtime/uc04/eval.test.ts
node node_modules/typescript/bin/tsc
node --test dist/tests/runtime/uc04/recovery.test.js dist/tests/runtime/uc04/restart.test.js dist/tests/runtime/uc04/eval.test.js
```

## What to test

- Prioritize critical functionality: core business logic, authentication, important API endpoints, database operations, and essential user workflows.
- Focus on high-risk areas: where a failure would have the greatest impact.
- Keep testing minimal: write only meaningful tests that catch realistic bugs; avoid excessive coverage, redundant tests, and trivial assertions.
- Choose the test level: prefer fast unit and integration tests; add E2E tests only for essential user journeys.
- Avoid overengineering: use existing tools and conventions; do not add unnecessary frameworks, mocks, or complex test infrastructure.
- Verify and report: run the relevant tests, fix discovered issues, and summarize what was tested, what passed, and what remains risky.

## Test-first implementation

- For code changes, use the repository's `tdd` skill and write or update focused behavioral tests before implementation.
- Run focused checks during implementation; GitHub CI runs broader regression suites through the PR-first workflow. For a local timeout without a concrete result, use the escalation policy below.
- Treat unrelated collection, environment, harness, or fixture failures as blockers to test evidence, not as a passing behavioral test.
- Do not skip coverage, weaken assertions, change expected behavior, or relax a safety constraint just to obtain a passing result.
- Acceptance evidence checks the returned outcome and persisted state separately; a passing command does not establish acceptance when either result is wrong.
- On refusal or denial, assert zero effects: persisted state is unchanged and no downstream port, tool, or external effect runs.
- For a public port-only wrapper, verify that it forwards the expected input, preserves the returned outcome, and adds no policy or side effect.
- When changed logic spans a meaningful predecessor-to-successor transition, cover at least one such flow; do not test every graph edge or trivial edit. Test names, comments, and acceptance claims must match the exercised boundary: a node-factory test proves node behavior; graph routing requires invoking the graph through the relevant transition. If the required witness belongs to another task, record the gap, owner, and completion dependency; ownership or deferral does not establish a passing criterion.
- For changed decisions, identify the behavior each regression protects and assert its observable outcome and relevant effects. Prefer meaningful behavioral coverage over a raw coverage percentage. Use a focused mutation check when it is unclear whether an assertion distinguishes the intended branch; a numeric mutation gate or tests for equivalent mutants are not required by this guidance.
- For UC-03, select applicable boundary regressions for mixed-version input, missing authority, forged receipts, refusal with zero effects, and no-funds settlement. These are focused boundary evidence, not a per-task review or universal matrix.

## Reporting results

For local checks that time out without a concrete result, follow [local timeout escalation](../docs/agents/verification-evidence.md#local-timeout-escalation): preserve inconclusive evidence, stop local retries and use authorized exact-head GitHub CI. For changed CLI/generated-module/subprocess boundaries, follow [focused compiled checks](../docs/agents/verification-evidence.md#focused-compiled-boundaries).

Generate verification summaries from retained criterion/check evidence, naming the candidate and artifacts. Missing evidence remains NOT-RUN; preserve failed and inconclusive receipts. Report exact commands and exit statuses, and distinguish passed, failed, and unrun checks. For criterion-level task evidence and handoff status, follow the [task-verification contract](../docs/agents/task-verification.md); explain why an applicable check was not run. A focused pass proves only the behavior it exercised.

For focused mutation evidence, retain the exact mutation and confirm it changed the intended source before running the test. Check that it alters the targeted decision for the fixture, especially for compound conditions. Count a mutant as detected only when the relevant behavioral assertion fails; compilation, collection, or harness failures are inconclusive. A source edit that did not apply is an invalid experiment, not a surviving or detected mutant. Restore the original source, verify restoration, and rerun the focused check on the clean candidate. Keep mutant output separate from clean-candidate evidence.

Task completion requires integrated implementation and passing applicable checks; feature completion also requires resolved test, convergence, and review gates. Historical or intentionally red runs do not establish current readiness.

Use the [PR-first publishing command](../docs/agents/pr-workflow.md#publish-a-draft): explicit push-only opens the paired drafts, then GitHub Actions runs regression and full suites. Workers, mergers and reviewers retain focused checks. `publish --mode full` retains the optional local gate. Report skipped local suites and pending or failed CI accurately. The tracked-file gate rejects installed node_modules at any depth and root docs/verification records, including force-added ignored files; local untracked artifacts and tracked lockfiles are permitted. The `ci-v5` policy requires four exact-head GitHub Actions successes with bare check names and Ubuntu-only jobs; `build`, `contributor-tooling-tests` and `runtime-tests` are additionally required for push-only workflow readiness and completion (without changing branch protection), and historical ci-v1–ci-v4 need audited merged bindings (see the [Ubuntu-only amendment](../specs/006-ci-test-quality/contracts/ubuntu-only.md)). Unresolved comments and CodeRabbit approval remain advisory for the merge decision. These gates verify repository helpers, context consistency and runtime bootstrap integration; they do not verify planned product-runtime capabilities.

The contributor-checks workflow runs `pnpm run lint` and `pnpm run format:check` before contributor tests. CI tool acquisition and bounded download retries are described in the [PR workflow](../docs/agents/pr-workflow.md#publish-a-draft).

## Local helper tests

See the [local helper tests](../docs/agents/contributor-test-reference.md#local-helper-tests) reference.

## Context consistency check

See the [context consistency check](../docs/agents/contributor-test-reference.md#context-consistency-check) reference.

## Context updater tests

See the [context updater tests](../docs/agents/contributor-test-reference.md#context-updater-tests) reference.

## Runtime bootstrap gate

See [runtime bootstrap verification](testing-runtime.md) for commands, controlled evidence and compatibility boundaries.

## Paired publication tests

Paired publication uses `tests/agents/publication-targets.test.mjs`, `tests/agents/submission-pr.test.mjs`, `tests/agents/paired-issues.test.mjs` and the PR-helper integration tests. They exercise configured-target refusal, unrelated Git histories with exact source-tree snapshots, fast-forward mirror updates, interrupted publication recovery, stable ticket identity, duplicate refusal, canonical Windows fixture paths and publication of the validated body snapshot through disposable Git repositories and injected GitHub APIs. These tests create no live review or submission objects. New-publication regressions additionally cover unnumbered scoped branch names, matching paired PR titles, action summaries, three-section descriptions, full-name collisions in live and paginated historical refs, development-based mirror ancestry distinct from main, unchanged base refs, and legacy main-record verification with target-change refusal. Version 1 numbered records retain their naming and number-inventory rules; new records use version 2. Preflight accepts current and historical syntax; strict naming and inventory checks run before first publication and prepare-next.

Paired documentation eligibility uses `node --test tests/agents/paired-merge-eligibility.test.mjs` with disposable Git repositories and simulated GitHub reads. Focused fixtures exercise allowed prose, policy exclusions, exact paired identity/tree/base binding, later-page check selection and rerun failure, changed observations, missing objects and unchanged local files. These checks establish exercised preview behavior only; live eligible pairs and actual merging are not verified.

Paired issue close and follow-up behavior uses `tests/agents/complete-paired-issues.test.mjs` and `tests/agents/paired-issue-followup.test.mjs` at the CLI and GitHub boundaries. Coverage includes read-only candidate association, evidence preview, exact stable-key identity, both-PR merge/source-tree and public current-head CI admission, metadata-only audit comments, per-comment/per-close revalidation, and interrupted-close recovery. Disposable fixtures close no live issues; helper output does not decide whether acceptance criteria are true.

## Evidence boundaries

Task state and authorization come from each feature's `tasks.md` and `contracts/decisions.md`; current repository evidence is in the [implementation status ledger](progress_checker.md). Keep planned preparation separate from observed local evidence, and keep historical or intentionally red runs out of current readiness claims.

- UC-05 Phase 8 evidence and remaining external prerequisites are tracked in the [task ledger](../specs/003-uc05-human-approval/tasks.md), [decision record](../specs/003-uc05-human-approval/contracts/decisions.md), and [implementation status](progress_checker.md). At historical pre-T020 development `94a7ed3`, the 2026-11-12 gate audit ran `node --test tests/runtime/approvals/*.test.ts` (289 passed, exit 0) and `node --test tests/runtime/unit/approval-real-provenance.test.ts tests/runtime/uc04/restart.test.ts` (5 passed, exit 0) while all 104 real/restart vectors were not-run, and independent service/file-store probes confirmed receipt/mapping blockers (subsequently resolved before T020; archived under `.agent-work/2026-11-12/uc05-gate-readiness/`). The separate UC-04 process fixture does not prove UC-05 approval/claim/effect restart. Current `T020`–`T022` runs on `9896b8d1` (`feat/uc05-restart-acceptance`) pass all 104 `real`+`restart` vectors (`fullAcceptance: true`, WSL Linux PTY for C11 signals, sentinel profile, no egress) and 16 regression suites (`362/362` source & emitted, `UC05_TEST_REAL=1`) pending final merger/review/CI and merge.

UC-05 shared evaluation registers 104 vectors for controlled grading/admission checks; missing adapters stay not-run. See [commands and evidence limits](../eval/uc05/README.md).
- UC-03 Phase 4 repair/replan evidence is tracked in the [task ledger](../specs/001-verified-code-repair/tasks.md) and [implementation status](progress_checker.md). Focused mock-backed checks establish only exercised behavior; real execution, adapters, durable accounting, process restart, and full phase acceptance remain gated.
- UC-03 T024/T025 hold single-attested real evidence via Feature 007 T051/T052, while independent owner signatures, T026/T066, G-RESTART/T032, and full Phase 5/6 acceptance remain gated. Candidate-specific review and test evidence belongs to its pinned snapshot.
- Real-tier evaluation commands are executed locally on the operator host and are never run by CI:
  - Host operational preflight: `node dist/src/cli/evaluate.js preflight --host <host.json>`
  - Product CLI live evaluation (operator host only): `node dist/src/cli/evaluate.js run --host <host.json> --mode real --cases C01` (explicit plan/verification stdin approvals) and `--cases C02` (empty stdin; no speculative edits)
  - Workflow evaluation comparison CLI: `node dist/eval/uc03/compare.js --baseline <file> --candidate <file> [--strict-same-config] [--output <file>]`
  - Real containment probe: `node dist/tests/runtime/security/uc03-real-containment-probe.js`
  - Real approvals probe: `node dist/tests/runtime/integration/uc03-approvals-real-probe.js`
  - UC-05 complete real+restart catalog (Docker/Linux PTY required): `node tests/runtime/approvals/full-integration.ts --out <report.json>` and `node dist/tests/runtime/approvals/full-integration.js --out <report.json>` (plus `real-integration.{ts,js}` for the 82 `real` subset). Passes all 104 `C01`–`C24` vectors across two runs (`fullAcceptance: true`); excluded from default CI globs.
  - Real success campaign runner: `node dist/tests/runtime/integration/uc03-success-real-run.js --campaign`
  - Real success evidence checker: `node dist/tests/runtime/integration/uc03-success-real-evidence.js --evidence <dir>`
  - UC-03 [Groq](../src/foundation/groq.ts) uses `GROQ_API_KEY`. GPT-OSS uses strict coder schemas. Scan mixed history with both keys. Public pins belong in source only.
  - Real-tier leak scanner: `node dist/src/cli/real-tier-scan.js --dir <evidence-dir>` (also `--staged`, `--all`, `--range <base>`)
  - Operator local console (real-ready catalog-only, custom-bug deferred): `node dist/src/cli/evaluate.js serve --host <host.json>` (real-route browser evidence is local operator/T3-browser driven, not CI).
  CI never runs these commands because runner file names end in `-run`, `-probe`, or `-evidence` (e.g., `uc03-real-containment-probe.ts`, `uc03-approvals-real-probe.ts`, `uc03-success-real-run.ts`, `uc03-success-real-evidence.ts`), so the CI test globs (`tests/runtime/**/*.test.*` and `dist/tests/runtime/**/*.test.js`) skip them; `serve` is an operator command, not a test.
- Controlled console and milestone suites match those globs and run in CI; locally: `node --test tests/runtime/unit/workflow-evaluation.test.ts tests/runtime/unit/evaluation-console.test.ts tests/runtime/unit/evaluation-console-host.test.ts tests/runtime/unit/evaluation-console-page.test.ts tests/runtime/integration/evaluation-console-journey.test.ts` and `dist/` counterparts (`#286`, `T019`, `T031`, `G-RESTART`, and full `C01–C17` suite acceptance remain open).

Archived worker and gate runs live under `.agent-work/<date>/`; use the task ledger and linked evidence for current status. Contributor-tooling maintenance handoffs and focused checks follow [workspace guidance](../docs/agents/workspace.md) and [orchestration tools](../docs/agents/orchestration-tools.md); they do not establish full runtime or contributor verification, review, publication, or remote readiness.
