# Spec: SDD workflow on to-spec, to-tickets and implement-spec

## Problem Statement

Contributors plan new features with Spec Kit: `speckit-specify` writes `spec.md`, `speckit-plan` writes `plan.md` with research, data-model, contracts and quickstart, and `speckit-tasks` writes a `tasks.md` ledger in strict checklist syntax. Implementation then runs through `build-spec`. The ceremony is heavy, `tasks.md` is a horizontal file-path checklist rather than vertical slices, and the planning output is spread over many artifacts. The repository already vendors Matt Pocock's `to-tickets`. The user wants new features to follow his lighter spec → tickets → implement-spec flow, while keeping the repository's guardrails.

## Solution

New features are planned with `/to-spec` (one spec file) and `/to-tickets` (one file per vertical-slice ticket, with blocking edges), and pass the existing two-reviewer planning gate adapted to those files. They are built with `/implement-spec`, adapted to the repository: frontier dispatch from ticket files, fresh implementers using `tdd`, the merger contract, a branch-wide `code-review`, push-only publication and the context refresh. Artifacts stay as repository files. Features 001–009 keep Spec Kit and `build-spec` until they close.

## User Stories

1. As a coordinator, I want `/to-spec` to write `specs/<feature>/spec.md` from the conversation, so that planning produces one reviewable document.
2. As a coordinator, I want `/to-spec` to agree test seams with the user before writing, so that tickets target the highest existing seam.
3. As a coordinator, I want `/to-tickets` to write one file per ticket under `specs/<feature>/tickets/`, numbered in dependency order with "Blocked by" edges, so that the task graph lives in the repository.
4. As a coordinator, I want each ticket's Status line to be the task-status ledger, so that no separate `tasks.md` is needed.
5. As a planner, I want a validator that rejects a missing ticket, an unknown or cyclic blocking edge, or an invalid status, so that malformed graphs never reach implementation.
6. As a planning reviewer, I want the two review lanes to check story coverage by tickets, testable criteria and blocking edges, so that the P0/P1 gate still applies.
7. As a coordinator, I want `/implement-spec` to compute the ready frontier from ticket files and dispatch one fresh implementer per ticket in its own reserved worktree, so that independent tickets run concurrently.
8. As a coordinator, I want every accepted ticket to pass the repository's merger contract before integration, so that acceptance evidence stays independent.
9. As a coordinator, I want a branch-wide `code-review` once all tickets are done, with one fresh implementer fixing its findings, so that the integration branch is reviewed as a whole.
10. As a coordinator, I want implement-spec to publish with `pr-workflow.mjs publish --mode push-only`, so that titles, mirrors and review requests are handled by the helper.
11. As a contributor on feature 001–009, I want Spec Kit and `build-spec` to keep working unchanged, so that open work is not disrupted.
12. As an agent reading `AGENTS.md`, I want pointers to the new flow, so that I pick the right skill for a new feature.
13. As a maintainer, I want `.agents/skills` and `.claude/skills` to hold the same skill content, with a check that fails on drift, so that a skill edit cannot land in only one tree.
14. As a maintainer, I want vendored skills to record their upstream source and commit, so that upstream refreshes are traceable.

## Implementation Decisions

- Artifacts are repository files. `contracts/decisions.md` remains the authorization record. Paired GitHub issue publication is mandatory; repository files remain the source of truth.
- `/to-spec` replaces both `speckit-specify` and `speckit-plan` for new features. Research, data-model and contract notes become optional files linked from the spec.
- `/to-tickets` keeps its local dependency-aware readiness adaptation. In repository-file mode it writes `specs/<feature>/tickets/NN-<slug>.md` instead of `.scratch/`.
- A ticket's Status is one of `ready-for-agent`, `pending-dependencies`, `in-progress` or `done`.
- Planning helpers dispatch on the feature layout: a `tickets/` folder selects the ticket validator, and `tasks.md` keeps the existing validator.
- Vendored upstream skills are pinned to `mattpocock/skills` commit `3e16bfae` and record the commit in their metadata, as `to-tickets` already does.
- `build-spec` and the Spec Kit planning skills stay for features 001–009 and are labelled legacy for new work.

## Testing Decisions

- Test external behaviour through the planning helper's command-line interface, with fixture feature folders: valid graphs pass, and missing, unknown, cyclic or invalid-status cases fail with named errors.
- The skill-tree check is tested with temporary trees that agree, drift in content, and miss a skill.
- Skills are validated by a dry run on a sample feature folder: the frontier and the worker briefs are computed correctly.
- Prior art: `tests/agents/` tests for the planning workflow and PR workflow helpers.

## Out of Scope

- Migrating features 001–009 to tickets.
- Publishing specs or tickets to GitHub as the source of truth.
- Changing the merger contract, PR-first publication, merge authority or CodeRabbit policy.

## Further Notes

The user approved the six-ticket breakdown on 2026-12-07. This feature is bootstrapped by hand in the new format. Its own planning gate is the user's approval of the breakdown, recorded in `contracts/decisions.md`.
