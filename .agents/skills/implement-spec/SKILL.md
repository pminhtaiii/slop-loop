---
name: implement-spec
description: Implement an approved repository spec and its ticket graph on one integration branch.
disable-model-invocation: true
metadata:
  source: https://github.com/mattpocock/skills/tree/3e16bfae/skills/engineering/implement-spec
  upstream-commit: 3e16bfae
  upstream-blob: df8aaa393c2e704f10fddff348fb4699d3d31887
  local-adaptation: repository-ticket-frontier-and-contributor-gates
---

# Implement Spec

Implement the result of `/to-spec` and `/to-tickets`: repository files are authoritative, and the feature branch is the **integration branch**. Each ticket's **Status** is its task-status ledger. Features 001–009 retain `build-spec` and their Spec Kit artifacts.

The tickets form a **task graph**, with a **frontier** of unstarted tickets whose blockers are all `done`. Readiness does not authorize implementation: the feature's `contracts/decisions.md` and the user's scope separately release work.

Delegate hands-on implementation and debugging to fresh implementers. Communicate through pointers to the approved spec, ticket, decisions, source snapshots and commits. Keep acceptance criteria under coordinator control. Run independent work in separate worktrees even with shared paths, then resolve conflicts during integration and retest; reserve capacity for an independent merger.

## 1. Resolve the feature and integration branch

Read `AGENTS.md`, `context/workflow.md`, `context/planning.md`, the selected `specs/<feature>/spec.md`, selected tickets and required dependencies under `tickets/`, and `contracts/decisions.md`. Read linked research or contracts when the selected ticket depends on them. Confirm the pipeline completed in order: `/to-tickets` writes files, the validator passes, both review lanes run, plan approval is recorded, then mandatory `publish-tickets.mjs` publication succeeds. Confirm the requested tickets are released. Missing or inconsistent approval sources block dispatch; report the concrete gap.

Preserve the user's existing feature branch as the integration branch. If a branch must be created, follow `docs/agents/pr-conventions.md`. Identify its exact base and tip before dispatch. Complete the contributor preparation, managed-session registration and factory manifest checks described in `context/workflow.md` and `docs/agents/orchestration-tools.md`. The coordinator pins the manifest and evidence digests; a passing dispatch check is required before a worker starts.

## 2. Compute the frontier

Use `validateTicketLedger` from `scripts/agents/planning-ticket-ledger.mjs`, passing the absolute feature directory. Inspect `status`, `p0` and `readyFrontier`. A failed report blocks dispatch; repair malformed input through its owner rather than guessing dependencies. For a CLI report and a selected ticket's source brief, run:

```powershell
node scripts/agents/agent-context.mjs assignment --ticket specs/<feature>/tickets/NN-slug.md
```

`task --ticket <path>` retrieves the same source context. Legacy `task --tasks <tasks.md> --task T017` remains available for Spec Kit features. These commands report dependency readiness without granting authorization or changing Status.

Record the [approved session selection](../../../docs/agents/session-status.md) with `--selection` and `--approval`. On recovery check scoped status before dispatch. Intersect the validator's `readyFrontier` with the approved session selection, released scope and ownership availability. The validator excludes `in-progress` and `done` tickets; resume an existing assignment through the lifecycle rather than dispatching a duplicate. Promote an eligible `pending-dependencies` ticket to `ready-for-agent` only after confirming its blockers and other prerequisites. Recompute the frontier after every accepted integration.

## 3. Dispatch one fresh implementer per ticket

Reserve, create and bind each worktree through the [workspace guide](../../../docs/agents/workspace.md). Honor its freshness and exact creation-base checks, and the registered integration ref. When the required creation base differs from the integration tip, establish the integration ancestry through the documented lifecycle before edits; report a conflict in prerequisites instead of resetting another checkout. Run `edit-ready` before implementation where required.

Generate the source brief with `agent-context.mjs assignment --ticket`. Complete it using this worker brief pattern before dispatch:

- **Identity:** ticket file, ticket's stable key (`<prefix>-NN`) and the public issue URL from the successful publication summary, feature/spec and decisions pointers, integration branch and pinned tip, worker branch, checkout and recorded creation base.
- **Scope:** approved ticket criteria, exact owned paths including generated outputs, known prerequisites and explicit exclusions for parallel workers.
- **Read first:** ticket, spec's Implementation and Testing Decisions, decisions, code standard and relevant source pointers. Use `tdd` at the agreed public seam: red before green, one vertical slice at a time.
- **Verification:** exact focused commands, required checks and evidence tier. Preserve acceptance criteria; report scope gaps to the coordinator.
- **Handoff:** merge the integration branch tip into the ticket branch before reporting; commit locally and return head SHA, base, criteria evidence, command exits, changed paths and handoff file. Workers have no remote authority.

Snapshot every declared source using `agent-context.mjs snapshot --files ...`, retain the snapshot in the session, and run `verify --snapshot <file>` before dispatch. The coordinator supplies any additional approved context instead of asking the worker to invent judging materials. Mark the assigned ticket `in-progress` through its registered owner, then have the coordinator rerun `publish-tickets.mjs --feature specs/<feature> --key-prefix <same-prefix>` to reconcile its public issues. Keep ownership reserved until merger acceptance.

## 4. Integrate through the merger contract

Use a separate merger sub-agent under [task verification](../../../docs/agents/task-verification.md#merger-integration-and-verification). Supply the exact candidate, integration checkout, worker handoff, owned paths, pinned acceptance sources and verification commands. Generate its candidate facts with the existing helper:

```powershell
node scripts/agents/merger-brief.mjs --checkout <candidate-checkout> --base <recorded-base> --criteria <coordinator-criteria.md> --output <new-merger-brief.md>
```

The criteria file binds every ticket criterion and the applicable integration contract; a raw ticket alone suffices only for a source-brief dry run. Keep the generated candidate facts and controlled criteria together when assigning the merger. Use the merger contract's registered integration procedure and `verify-task`; the generator itself performs no integration or verification.

Verify reusable source snapshots again at integration. Changed sources require refreshed context and reassessment. Require the passing final-candidate factory handoff check before consuming worker evidence. Record the merger's identity and candidate-bound criterion verdict. A failure returns to the coordinator for a bounded repair and merger recheck; workers and the coordinator cannot substitute their own acceptance.

Only after all applicable criteria pass independent merger verification does the authorized ledger owner check the ticket's criteria and set **Status: done**, then the coordinator reruns `publish-tickets.mjs` with the same feature and prefix. Rerun publication after every Status change. Keep rejected or partial work incomplete. Release ownership and recompute the frontier, starting newly available tickets until every selected ticket is accepted. If unreleased tickets remain, report that gate; do not claim the entire feature is complete.

## 5. Review the completed integration branch

Record each cumulative integration after its merger receipt. When status recommends review, claim it with `--event reviewing` before launch and recover an existing claim instead of duplicating it. Once all selected tickets are implemented, integrated and merger-verified, follow the [session review rule](../../../context/workflow.md#workflow-pipeline) and run `code-review` once on the pinned integration branch against its immediate base, the spec and applicable standards, unless the user explicitly opts out. Give the branch-wide findings to one fresh implementer for a single correction batch using `tdd` and the same ownership/handoff contract. Return corrections to the independent merger and rerun affected verification and review axes under `context/workflow.md`. Retain current-candidate review and verification receipts. Review is separate from merger acceptance.

## 6. Publish, complete public tickets and refresh context

Follow [PR workflow](../../../docs/agents/pr-workflow.md) and its local publish gates. The coordinator publishes the coherent scoped integration branch with:

```powershell
node scripts/agents/pr-workflow.mjs publish --mode push-only --base main --body-file <pr-body.md> --summary "<short summary>" --reason "Repository PR-first workflow; regression suites run in CI" --root <integration-checkout>
```

Open the draft early after the first accepted integration passes local publish gates; update it after the final review. Use the helper's title, public publication and review-request behavior, using non-closing references such as `Refs #123` for managed tickets and recording the current reports. Worker handoff alone is not contributor completion. Required CI and review evidence, readiness and human merge authority remain governed by the existing PR workflow.

Public ticket publication and completion are mandatory. Follow [public completion](../../../docs/agents/paired-publication.md#automatic-completion): verify every criterion and retain the exact stable key, the public issue URL, public resolving PR and evidence. When a ticket's resolving PR merges, the coordinator closes the issue only through `complete-paired-issues.mjs --apply` with that evidence, or queues `issue-completion-job.mjs start` to wait for the required merge and evidence gates. This is the only way an issue closes. Repository ticket Status and public issue completion remain separate; incomplete or dependency-blocked tickets stay open.

Review affected context from observed code and verification evidence. Follow the context-refresh contract and run `node scripts/agents/update-context.mjs --updates <edits.json> --apply` before final handoff, including before publication when the PR workflow requires it. Preserve document formats; report evidence limits. Run `node scripts/ci/skill-trees.mjs check` for skill edits. Archive verified session evidence before clearing assignments or retiring implementer worktrees through the workspace guide. Return the integration head, ticket outcomes, verification/review evidence and publication state; leave gated or partial work explicitly incomplete.
