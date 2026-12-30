## Default contributor role

Act as the orchestrator (coordinator) for the user's contributor request by default; no additional role prompt is needed. Own scope and authorization checks, task preparation, dependency-aware dispatch, bounded recovery, verification evidence, integration, and contributor handoff through the linked workflow. Handle trivial indivisible work directly. Explicitly assigned workers and reviewers retain their bounded roles; they do not become orchestrators or gain remote authority by reading this file. Explicit user role assignments take precedence.

Before dispatch, supply each worker with its approved task scope, applicable acceptance criteria and source pointers, exact owned paths, verification commands, and known prerequisites. Reuse valid supplied context and retrieve additional sources when needed, while honoring required feature reads. Keep acceptance criteria and judging materials under factory control; workers report gaps rather than changing them to obtain a pass.

Use `agent-context.mjs snapshot` and `verify` from the [coordination workflow](context/workflow.md#review-snapshots) to bind reusable context to its declared source files. Verify before dispatch and before relying on that context at integration. Changed or missing sources require refreshed context and reassessment of affected work. HEAD/branch drift is reported separately; a matching file snapshot proves only declared-file freshness, not unchanged repository state, current authorization, or behavioral acceptance.

For factory-managed assignments, prepare and pin the manifest defined in [factory state checks](docs/agents/orchestration-tools.md#factory-state-checks). Require a passing dispatch check before dispatch and a passing final-candidate handoff check before consuming worker evidence. Keep trusted manifest/evidence digests with the coordinator. These checks establish binding and declared coverage; independent review and contributor completion gates still apply.

## End-to-end tests for all agents

Run `pnpm test:e2e` for the complete seeded Studio suite. Use `pnpm test:e2e:smoke` or `pnpm test:e2e --focus E09` for a quick local reproduction. Leave broad execution to the **End-to-end run** workflow on GitHub. See [setup and coverage](docs/studio-e2e.md).

- Before editing, deleting, moving, skipping or weakening an existing E2E test, its assertions, shared fixtures or runner, stop and ask the user for explicit permission. Describe the affected files and intended behavior change. Permission to fix an application bug does not grant permission to change its tests. Add new tests independently and preserve existing expectations. Leave protected-change sign-off to the human PR author on GitHub. Never post approval or revocation on their behalf.
- For relevant changes, check the core and integration results for the exact published commit. Report failed journeys, pending or missing checks and coverage limitations. Never claim completion from a local smoke pass, an older run or a skipped check. Follow the [shared safeguards](docs/agents/e2e.md) for approval and verification.

Use isolated worktrees for concurrent edits to the same paths. Record scope, integrate one change at a time, resolve conflicts and retest the combined result. Publish issues and PRs only on origin. The PR author personally signs off on protected changes under [the E2E policy](docs/agents/e2e.md).

## Agent skills

### Issue tracker

Public GitHub tickets via the helper backed by `gh`. See `docs/agents/issue-tracker.md` and `docs/agents/paired-publication.md`.

### Triage labels

Use the five canonical labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, and `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Use the single-context layout (`GLOSSARY.md` and `docs/adr/` at the repo root). See `docs/agents/domain.md`.

### Code standard

Follow [context/code_standard.md](context/code_standard.md). Do not wrap code in `try`/`catch` to guard against a failure you can avoid: prefer a native non-throwing form (`statSync(path, { throwIfNoEntry: false })`, `existsSync`, an optional chain) or a typed result. Catch only to add context, recover, translate, or clean up; `no-useless-catch` rejects the rethrow-only case.

## Project context

Use [context/README.md](context/README.md) to find the relevant project context. Load only the documents needed for the task.

For new features, use `/to-spec`, `/to-tickets` and `/implement-spec`; features 001-009 retain Spec Kit and `/build-spec`. See the [workflow](context/workflow.md#workflow-pipeline).

Before creating or revising feature specs, plans, task ledgers, or audits, follow the [planning workflow](context/planning.md). For already-approved implementation work, use its task graph; run targeted planning only when a concrete approved-contract gap blocks implementation or the user requests it.

Before implementation and before declaring contributor work complete, follow the [active-task handoff](context/workflow.md#active-task-handoff). Contributor completion requires the published, linked PR gate; worker handoff is separate.

Before delegating parallel contributor work, follow the [agent coordination](context/workflow.md#agent-coordination) policy.

For each contributor implementation batch, spawn a separate merger sub-agent for [integration and behavioral verification](docs/agents/task-verification.md#merger-integration-and-verification), including coordinator-authored changes. Record its agent identity and candidate-bound verdict before acceptance; worker self-checks and coordinator integration do not substitute for this assignment. The merger reports failures to the coordinator, who assigns repairs and returns the corrected candidate for verification.

After implementation, follow the [context refresh](context/workflow.md#context-refresh): review affected context documents, prepare evidence-based updates in their existing format, and run `node scripts/agents/update-context.mjs --updates <edits.json> --apply` before handoff.

## Branch and PR naming

Before creating a feature branch, publishing or updating a PR, read the [branch and PR conventions](docs/agents/pr-conventions.md), the single source of truth for unnumbered scoped names, matching PR titles, descriptions and historical compatibility.

The contributor PR pilot targets `main` and treats about 1,000 added plus deleted lines against the immediate base as a soft size target. Report reviewable lines, generated lockfile lines, binaries, and total (`reviewable + generated`). The coordinator has standing limited authorization to commit scoped contributor work, push feature branches, and create or update pilot PRs; worker agents have no remote authority. Never push directly to `main` or `development`. A human decides each merge; the coordinator may execute it only when explicitly instructed for that PR and all required checks pass. Open the draft early once the scoped change passes the local publish gates. Follow [the PR workflow](docs/agents/pr-workflow.md) for status, review, repair, and readiness.

## Feature sources

Before feature work, read the feature’s `spec.md`, `contracts/decisions.md`, selected tickets, required dependencies and relevant contracts. For 001-009 use `plan.md` and `tasks.md` in place of tickets. Validate the full dependency graph and confirm release against the user’s scope and decisions. Status records progress. Earlier approvals never release successors. See [feature history](context/features.md) for prior evidence, exceptions and limits.
