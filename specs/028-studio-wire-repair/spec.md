# Studio isolated repair pipeline

## Problem Statement

Studio creates an isolated task but the default live project configuration lacks a task host. Progress carries no repair instruction. A developer cannot run the repair across this boundary.

## Solution

Connect the existing Studio conversation and repair owners to the Phase 2 task lifecycle. Stop at a local verification result and retain the task for later review.

## User Stories

1. As a developer I want my repair instruction applied once to the selected project's captured files.
2. As a developer I want to see the actual check outcome for isolated edits while my staged and unstaged work stays intact.
3. As a developer I want to resume an interrupted task explicitly without repeating completed work.

## Implementation Decisions

Use the authenticated project flow from [onboarding](../026-local-project-onboarding/spec.md) and preserve [checkpoint invariants](../027-studio-task-checkpoints/spec.md). Bind a bounded nonempty instruction to operator, selection, task and captured input before execution. Keep existing injected hosts compatible. Compose the live host only from trusted configured owners. Reject unavailable dependencies, stale bindings, scope violations and exhausted limits before affected work. Preserve existing approval checks. Never accept command, scope, evidence or authority from the browser.

Run one linear supported repair through existing coder and isolated runner owners. Supply admitted files only. Save validated scoped deltas through task events before checks. Bind results to the exact saved tree. Retain failure and uncertain outcomes without claiming verification. No delivery, independent review, publication, parallel writers or new automatic commit permissions.

Use the existing private journal. Reopen without dispatch. Explicit Resume must revalidate identity, permissions, limits and the next operation. Stop on uncertain effects. Keep provider credentials and host paths out of browser results and checkpoints.

## Testing Decisions

Use Studio browser and authenticated HTTP with temporary Git repositories, real host composition and controlled provider and runner boundaries. Cover staged and unstaged edits, refusal, failed checks and restart. Add tests independently. Record a separate live demonstration only with a permitted configured provider and isolated runner. Controlled evidence cannot establish live success.

## Out of Scope

Phases 3–7, changing protected journeys, widening agent Git access and new execution policies.

## Further Notes

Part of [the local project map](https://github.com/pminhtaiii/slop-loop/issues/641). See [release boundaries](contracts/decisions.md).
