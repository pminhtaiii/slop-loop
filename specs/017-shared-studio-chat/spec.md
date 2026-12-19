# Shared Studio chat

## Problem Statement

Switching away from Ask codebase changes the navigation, message layout and composer. A reopened repair can even suggest an approval inspection when the original bug is unavailable.

## Solution

Use the merged UC-02 chat presentation across all six explicit workflows. Keep the operator in one familiar thread layout with workflow-specific fields, evidence and authorized actions.

## User Stories

1. As a developer, I want to switch between a cited answer and a repair and reopen each in its own history without losing its identity.
2. As a reporter, I want to submit a bug, see progress, answer clarifications and inspect the plan, diff and checks in the thread.
3. As an approver, I want to inspect the current request, approve or reject it and distinguish approval from resuming work.
4. As a reporter, I want to clarify an issue and inspect the recommendation in the same layout.
5. As an operator, I want to inspect an existing task and use only recovery actions its owner permits.
6. As a reviewer, I want findings and evidence for the selected verified version and a clear refusal when unavailable.
7. As an operator, I want switching workflows, starting fresh and changing credentials to keep unrelated drafts, actions and late replies separate.

## Implementation Decisions

Reuse the UC-02 sidebar, thread, message actions, expandable evidence and bottom composer styling. Keep six explicit selectors, accessible labels and keyboard operation. Show structured inputs where required and suppress unsupported free text. Preserve existing HTTP actions, SSE replay, explicit target selection, owner validation and unknown-outcome handling. History lists only existing authorized sessions or in-memory references scoped by operator, workflow and target. Reopen through existing reads. New chat resets local selection without deleting or dispatching work. Clear private state on operator change. Never infer consent or recovery from text.

## Testing Decisions

Use real Chrome at 1280px with controlled loopback owners through Studio. Extend the existing studio-questions-repair, studio-decisions and studio-conversation browser journeys. Check visible layout, history, evidence, keyboard access, horizontal overflow and exact owner call counts including stale, delayed and refused responses. The baseline repair fixture holds its response while waiting for obsolete wording. Synchronize on visible admission before releasing it. Require successful cleanup and distinguish harness failures from UI assertions.

## Out of Scope

Mobile acceptance, live providers, Docker runs, new storage, backend authority changes and automatic handoffs.

## Further Notes

See [decisions](contracts/decisions.md) and [tickets](tickets/).
