## Default contributor role

Act as the orchestrator (coordinator) for the user's contributor request by default; no additional role prompt is needed. Own scope and authorization checks, task preparation, dependency-aware dispatch, bounded recovery, verification evidence, integration, and contributor handoff through the linked workflow. Handle trivial indivisible work directly. Explicitly assigned workers and reviewers retain their bounded roles; they do not become orchestrators or gain remote authority by reading this file. Explicit user role assignments take precedence.

Before dispatch, supply each worker with its approved task scope, applicable acceptance criteria and source pointers, exact owned paths, verification commands, and known prerequisites. Reuse valid supplied context and retrieve additional sources when needed, while honoring required feature reads. Keep acceptance criteria and judging materials under factory control; workers report gaps rather than changing them to obtain a pass.

Use `agent-context.mjs snapshot` and `verify` from the [coordination workflow](context/workflow.md#review-snapshots) to bind reusable context to its declared source files. Verify before dispatch and before relying on that context at integration. Changed or missing sources require refreshed context and reassessment of affected work. HEAD/branch drift is reported separately; a matching file snapshot proves only declared-file freshness, not unchanged repository state, current authorization, or behavioral acceptance.

For factory-managed assignments, prepare and pin the manifest defined in [factory state checks](docs/agents/orchestration-tools.md#factory-state-checks). Require a passing dispatch check before dispatch and a passing final-candidate handoff check before consuming worker evidence. Keep trusted manifest/evidence digests with the coordinator. These checks establish binding and declared coverage; independent review and contributor completion gates still apply.

## End-to-end tests for all agents

Run `pnpm test:e2e` for the complete seeded Studio suite. Use `pnpm test:e2e:smoke` or `pnpm test:e2e --focus E09` for a quick local reproduction. Leave broad execution to the **End-to-end run** workflow on GitHub. See [setup and coverage](docs/studio-e2e.md).

- Before editing, deleting, moving, skipping or weakening an existing E2E test, its assertions, shared fixtures or runner, stop and ask the user for explicit permission. Describe the affected files and intended behavior change. Permission to fix an application bug does not grant permission to change its tests. Add new tests independently and preserve existing expectations. Leave protected-change sign-off to the human PR author on GitHub. Never post approval or revocation on their behalf.
- For relevant changes, check the core and integration results for the exact published commit. Report failed journeys, pending or missing checks and coverage limitations. Never claim completion from a local smoke pass, an older run or a skipped check. Follow the [shared safeguards](docs/agents/e2e.md) for approval and verification.

## Temporary public migration

During the transition publish only to origin. The metadata validator accepts feature branches into development and main. Keep the existing development publication route for the compatibility release and obtain explicit approval for each merge. Pause legacy paired ticket jobs and use the public issue tracker directly until the public-only helpers land. These instructions override older paired-publication directions below.

## Agent skills

### Issue tracker

Paired GitHub tickets via the helper backed by `gh`. See `docs/agents/issue-tracker.md` and `docs/agents/paired-publication.md`.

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

The contributor PR pilot targets `development` and treats about 1,000 added plus deleted lines against the immediate base as a soft size target. Report reviewable lines, generated lockfile lines, binaries, and total (`reviewable + generated`). The coordinator has standing limited authorization to commit scoped contributor work, push feature branches, and create or update pilot PRs; worker agents have no remote authority. Never push directly to `main` or `development`. A human decides each merge; the coordinator may execute it only when explicitly instructed for that PR and all required checks pass. Open the draft early once the scoped change passes the local publish gates. Follow [the PR workflow](docs/agents/pr-workflow.md) for status, review, repair, and readiness.

<!-- SPECKIT START -->
## Active Spec Kit features

- SDD skill workflow (010): [spec](specs/010-sdd-skill-workflow/spec.md), [decisions](specs/010-sdd-skill-workflow/contracts/decisions.md), and [tickets](specs/010-sdd-skill-workflow/tickets/). Tickets 01-06 are released at source/controlled-test tier; ticket status records progress.
- Long-run automation (011): [spec](specs/011-long-run-automation/spec.md), [decisions](specs/011-long-run-automation/contracts/decisions.md), and [tickets](specs/011-long-run-automation/tickets/). Tickets 01-04 are released at source/controlled-test tier; real runs and per-PR merge authority remain separately gated.

- Product reviewer (UC-06): [spec](specs/009-reviewer-agent/spec.md), [plan](specs/009-reviewer-agent/plan.md), [tasks](specs/009-reviewer-agent/tasks.md), and [decisions](specs/009-reviewer-agent/contracts/decisions.md). T001 records Trọng Tấn and user-relayed owner agreement; T002–T010 retain controlled acceptance, and Phase 6 T011–T013 are verified at real/quality/restart tier (`2026-12-14`: Docker `29.10.1` + DinD + Groq `openai/gpt-oss-120b` completing `Deliver`, `12/12` `Q01`–`Q12` `tp=6, fp=0`, and `5/5` joined-PID `SIGKILL` recovery; host default `profile.json` retains `20b` at 11/12). UI cannot synthesize review authority/reservations; without a compatible admitted route it refuses before provider dispatch. Pricing remains `placeholder-unverified` and merge remains human-gated. Use the ledger for candidate-bound evidence.

- Evidence-backed repository questions: [spec](specs/008-retrieval-augmented-generation/spec.md), [plan](specs/008-retrieval-augmented-generation/plan.md), [tasks](specs/008-retrieval-augmented-generation/tasks.md), and [decisions](specs/008-retrieval-augmented-generation/contracts/decisions.md). T043 is the narrow post-acceptance exception for paired memory and metered rewriting ([controlled evidence](specs/008-retrieval-augmented-generation/checklists/conversation-rewriting.md)). User-owned CLI assessment and merge remain separate. The accepted baseline is frozen; preserve locked Mục 5, fixture profiles, datasets/gold spans, grading criteria, guarded read-only sources, HTTP/session/persistence and provider accounting. The user closed T041/G-QUALITY with exceptions on 2026-12-12. See [acceptance evidence](specs/008-retrieval-augmented-generation/checklists/live-quality-acceptance.md) for 42/42 technical checks, three controlled exhaustion passes, 23/42 overall, AI-assisted review and limitations. Final authorization covers the evaluator projection correction, separate offline regrade, documentation, verification, scoped commit/push, existing paired Draft updates and CI. No further tuning, Live/Ragas, CodeRabbit or automatic merge. New UC-02 branches use feat/rag-*. The task ledger and [implementation evidence](specs/008-retrieval-augmented-generation/checklists/implementation-evidence.md) own current progress; controlled/CI passes cannot establish model quality.

- Observable Python repair evaluation: [spec](specs/007-runtime-evaluation-integration/spec.md), [plan](specs/007-runtime-evaluation-integration/plan.md), [tasks](specs/007-runtime-evaluation-integration/tasks.md), and [decisions](specs/007-runtime-evaluation-integration/contracts/decisions.md). T001–T011 retain the 2026-11-01 source/controlled-test release; T012–T018 hold the separate 2026-11-04 release for diagnostics, comparison and the local console, also source/controlled-test only. The 2026-11-04 host-composition correction T019–T034 was planned, then the T019 delegated agreement was recorded and T020–T034 separately released for source/controlled-tier implementation the same day; its [contract](specs/007-runtime-evaluation-integration/contracts/host-composition.md) rests on that delegated attestation plus Thanh Tan's and Trong Tan's user-relayed 2026-11-28 statements (T019 checked 2026-11-29). Real-owner delivery, provider/container execution, containment, approval, grading and successors remain gated. Console real acceptance follows the first real repair; controlled checks imply no full-suite or restart acceptance.

Before feature work, read its linked `spec.md` and `contracts/decisions.md`, plus the selected ticket for new features or `plan.md` and `tasks.md` for features 001-009. The applicable ledger records completion; the decision record carries authorization. A completed task or earlier phase authorization does not release successor work. Keep capability claims within the evidence those records support.

- Contributor CI and mutation-guided test quality: [spec](specs/006-ci-test-quality/spec.md), [plan](specs/006-ci-test-quality/plan.md), [tasks](specs/006-ci-test-quality/tasks.md), and [decisions](specs/006-ci-test-quality/contracts/decisions.md). Planning and independent planning review only are authorized. The proposed CI split retains direct required checks and historical identity compatibility; mutation CI is manual/report-only. No pre-PR hook, numeric mutation gate, requirement to kill equivalent survivors, implementation, live protection change or merge is released by these artifacts.

- UC-01 evidence-backed issue triage: [spec](specs/002-uc01-issue-triage/spec.md), [plan](specs/002-uc01-issue-triage/plan.md), [tasks](specs/002-uc01-issue-triage/tasks.md), and [decisions](specs/002-uc01-issue-triage/contracts/decisions.md). Use the decision record for current scope and authorization. T013 was separately authorized on 2026-10-28 (Asia/Bangkok) for actual UC-03 receiver compatibility under `uc01-uc03-receiver-v1` after UC-03 T011/T012; its task ledger owns acceptance status. T011/T012, T015/T016, real adapters, production choices and model-quality evaluation remain gated. Mock checks establish only exercised local behavior.
- UC-03 verified code repair: [spec](specs/001-verified-code-repair/spec.md), [plan](specs/001-verified-code-repair/plan.md), [tasks](specs/001-verified-code-repair/tasks.md), and [quickstart](specs/001-verified-code-repair/quickstart.md). The [decision record](specs/001-verified-code-repair/contracts/decisions.md) records the separately authorized Phase 4 T015–T018 work on `feat/uc03-bounded-repair` (2026-10-21, Asia-Saigon): mock-backed repair and replan only. Phase 5 onward, real execution, and production adapters remain gated. UC-03 T011/T012 and UC-01 T013 were separately authorized on 2026-10-28 (Asia/Bangkok) for pure supplied-task intake and versioned receiver compatibility without dispatch, repair or new shared-owner implementation. Task status reports progress, not authorization; mock checks establish only exercised local behavior.
- UC-05 bound human approval: [spec](specs/003-uc05-human-approval/spec.md), [plan](specs/003-uc05-human-approval/plan.md), [tasks](specs/003-uc05-human-approval/tasks.md), and [decisions](specs/003-uc05-human-approval/contracts/decisions.md). Phase 8 was separately authorized on 2026-10-22 (Asia-Saigon) with subsequent UC-05 real/restart completion releases recorded in decisions. `T020`–`T022` pass all 104 `real` and `restart` vectors (`fullAcceptance: true` on `9896b8d1`, `16` regression suites `362/362` source & emitted) and publish the `X05-GATE` handoff in `tasks.md`/`decisions.md`, subject to final clean-commit merger/review/convergence, exact-head public CI, and human merge; keep planned and observed evidence tiers separate and preserve canonical signatures and owner boundaries. Live-provider model quality and protected-branch merge remain separate.
- Paired PR eligibility preview: [spec](specs/005-paired-merge-eligibility/spec.md), [plan](specs/005-paired-merge-eligibility/plan.md), [tasks](specs/005-paired-merge-eligibility/tasks.md), and [decisions](specs/005-paired-merge-eligibility/contracts/decisions.md). The authorized first scope is a read-only documentation eligibility report; independent planning reviews must pass before implementation. Automatic merging and broader eligibility categories remain gated.
<!-- SPECKIT END -->
