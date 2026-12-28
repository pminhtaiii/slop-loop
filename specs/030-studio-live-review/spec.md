# Live review for isolated Studio repairs

## Problem Statement

Unified chat can start a local task, but the ordinary launcher has no admitted repair owner. The controlled host in [Phase 3](../029-studio-review/spec.md) does not connect an operator's project to a live coder or reviewers.

## Solution

Let an operator opt one local project into a bounded Groq repair in unified chat. Run isolated checks and show independent Standards and Spec results before any approval. Reopen the same task for explicit continuation. See [authority](contracts/decisions.md).

## User Stories

1. As an operator I can submit an instruction for my configured Python project and see real checks and both independent diff reviews without modifying my checkout.
2. As an operator I can reopen a paused review or request one consolidated correction, check it, and return the delta to both reviewers without losing earlier findings or exceeding the budget.

## Implementation Decisions

- Use the existing Studio server, project selection, task checkpoints and review pipeline. Make the local project flow available at `/conversation/thread`. Keep issue import separate. No browser-supplied grants, keys, commands or filesystem paths. Explicit trusted configuration pins the eligible project, approved plan, instruction, scope, read set, checks and free model route. Refuse mismatch or missing prerequisites before effects.
- Use existing validated UC-03 and UC-06 boundaries. The coder receives only admitted files and may propose a patch to allowed source files. Require a reproduced failure and passing candidate checks in a pinned, network-disabled, resource-bounded Python container without host mounts or credentials. Never run submitted code on the host.
- Both reviewers are read-only and inspect the full checked diff and bounded evidence independently. Display blockers, holds and passes in unified chat. Require operator approval even for an ordinary pass. Keep the developer checkout and index intact.
- Bind every call, reservation, observed usage and disposition to the task and operation. Keep credentials, raw prompts and private reasoning out of logs. Persist a shared call ceiling across restart. Respect tighter owner limits. Do not repeat uncertain calls, invent approval, substitute providers or silently fall back to fixtures.
- Preserve Phase 3 semantics for explicit resume, one combined assignment per round and at most three rounds. Restore each role from validated task-private history with its prior context, current delta and full diff access. Hold on missing continuity or stale authority. Never auto-dispatch when reopening.

## Testing Decisions

Use authenticated Studio HTTP and real Chrome unified chat with temporary Git repositories and real checkpoints, following Phase 2 and Phase 3. Control external responses for deterministic faults. Exercise the production composition with a disposable Python project, pinned Docker checks and real Groq calls separately. Record redacted browser outcomes, counts, usage and checkout integrity. A provider refusal is not live success. Stop at the approval boundary.

## Out of Scope

Delivery, committing the sample repair, pushing sample files, changing protected tests, sending the user's project to providers or asserting general model quality.

## Further Notes

Part of [Phase 3](https://github.com/pminhtaiii/slop-loop/issues/644) under [the map](https://github.com/pminhtaiii/slop-loop/issues/641).
