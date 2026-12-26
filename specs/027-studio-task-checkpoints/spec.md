# Studio task checkpoints

## Problem Statement

A developer stages one edit, saves another in the same file and requests a repair. Studio must preserve both edits across a crash without attributing either to the agent. Requiring a prompt at every save or a review between edits would interrupt the repair.

## Solution

Start one isolated task from the saved working state. Preserve incomplete work automatically. Show the developer what was verified, what still fails and when a decision is needed. On restart recover locally and wait for Resume. Retire temporary work after confirmed delivery or explicit discard.

## User Stories

1. As a developer, I want the agent to see saved files including eligible new tests while my staging area stays intact.
2. As a developer, I want to keep coding on my branch without changing the agent's baseline.
3. As a developer with existing code and no Git history, I want automatic setup only at repair time.
4. As a developer, I want recoverable progress even when tests fail, without approving each save.
5. As a developer, I want interrupted work recovered once without unexpected execution or lost edits.
6. As an approver, I want pending and rejected decisions, costs and limits preserved across restarts.
7. As a developer, I want unrelated failures explained during work and in the final summary without expanding the ticket.
8. As a developer, I want only verified low-risk changes committed automatically and control over consequential changes.
9. As a developer, I want temporary resources reclaimed without losing unfinished work or the record of delivery.

## Implementation Decisions

### Ownership and baseline

Extend the [Phase 1 capture](../026-local-project-onboarding/spec.md) at repair start. Keep the authenticated project binding and stable double read. After admission persist a host-private task record before exposing a workspace. Bind task, canonical root and repository identity, starting HEAD or unborn marker, digests of ordered eligible base, staged, working and untracked layers including deletions, modes and policy version. Keep the admitted layers for recovery. Compare agent work only to the resulting saved tree. Reject stale receipts, root swaps, unresolved merges, unstable inputs and unsupported representations before dispatch.

The trusted host creates one detached native linked worktree with no initial checkout of raw HEAD. Populate it solely from admitted files. Use a task-only index and namespaced refs with expected-old-value updates. Never alter developer refs, index, files, config or environment. A baseline commit with no parents contains only eligible saved files. Git objects are shared and discoverable locally. Explain this in Studio. Never include internal history in delivery, logs, remote operations or agent requests. Removing refs cannot guarantee object erasure. Forbid secrets before object creation. Disable hooks, filters, helpers, replacement objects, implicit network and repository-directed execution. Refuse unsafe configuration, paths, links, ownership or unsupported isolation. Keep Git metadata and host state inaccessible to untrusted code, send only admitted files to the existing isolated runner and validate returned deltas against task scope.

Extend picker, profile revalidation and capture to represent absent Git and unborn HEAD explicitly with the same identity and input protections. Never interpret failure to resolve an existing commit as absence. For existing nonempty eligible code with no repository, initialize local Git automatically only at authorized repair start. This is the sole original-project setup exception. Require positive absence including enclosing repositories and linked metadata, recheck under exclusive setup ownership and never replace an existing Git directory. Support an unborn repository without moving its symbolic HEAD or creating the developer's first commit. Keep initialized metadata on discard. Empty folders stay read-only. On failure preserve partial state and reconcile before retry.

### Internal checkpoint and recovery

An internal checkpoint pairs a private task commit with authoritative workflow state. Only the runtime writes it. A coder may request one. Save after coherent edit batches, before destructive actions, retries, approval pauses and handoffs, after verification and at a configured maximum dirty interval. Reuse an unchanged tree while recording workflow transitions. Apply deterministic scope, secret and permission checks on every save. An incomplete implementation may checkpoint. No model review on this path. Checkpointing confers no permission to perform the next action. Block dependent actions on save failure and preserve unsaved work.

Serialize writers per task. Persist intent before effects with operation ID, expected parent, tree, task and workspace identity. Bind the resulting commit and durable state including next step, evidence, approval holds and budget reservations before acknowledging success. Reconcile a crash between writes only on a unique exact match including operation identity. Preserve unexplained edits, ambiguous effects or missing data on hold. Never reset, blindly replay or refund uncertain costs. Apply the same reconciliation discipline to setup, verified commits and cleanup. Recover without model calls or resumed execution. Resume requires explicit action, valid ownership and fresh permissions. Preserve rejection and pending approval through restart. Resume cannot override them. Reassess changed assumptions and invalidate stale evidence. Ordinary developer branch drift leaves the task baseline fixed. Report divergence for later delivery.

### Verified commit

A verified commit is one local task-owned candidate containing the agent delta relative to the captured baseline, separate from checkpoint history. Parent it directly to the baseline on a dedicated task feature branch. Keep this logical branch and all task refs under refs/studio/ outside ordinary heads and tags. Explain that a mirror push can include these refs. Never push that branch or expose baseline ancestry as a publication source. Hand off the exact delta, identities and evidence for later review and reconstruction. No developer branch mutation.

Run targeted baseline checks, then required project checks on the candidate through approved isolated recipes. For unexpected failures compare against the immutable baseline on demand with the same recipe, environment, dependencies and test selection. Require matching test identity and failure cause plus evidence of independence from changed behavior. Report proven unrelated failures in progress and final results with actual counts. Leave tests intact. They alone require no prompt when policy permits. Repair in-scope failures and new regressions within budget. Hold on ambiguity, flakes, missing evidence, zero tests, timeout or unsatisfied mandatory gates. Ask before prerequisite scope expansion. Never weaken checks to pass.

Bind results to task, exact tree, delta, policy and checks. Run deterministic risk rules and assess changed behavior at final verification. Authentication, authorization, billing, migrations, secret handling, CI, analyzer or protection changes and unresolved risk require approval even in innocuous paths. Never admit actual secrets. Honor earlier edit approvals. Show files, diff summary, verification and proposed message for a bound commit decision. Invalidate stale decisions on change. Rejection pauses the task. Only ordinary verified changes on the owned feature branch qualify for autonomous commit under an explicitly released policy exception. Independent delivery review belongs to Phase 3.

### Retirement

Require a trusted durable receipt matching task, candidate and requested destination (local delivery or confirmed PR creation), or explicit authenticated discard bound to current work. Local handoff alone cannot retire a pending PR request. Block cleanup on active writers, newer edits, ambiguous ownership or uncertain delivery. Retain paused, failed and interrupted tasks. Require released cleanup permission or explicit applicable deletion approval. Preserve UC-03 anchored volumes, immutable owner evidence, approvals and required recovery journals. Remove only the Studio-owned linked worktree, task scratch, internal refs and redundant task branch after checking identities and safe containment. Preserve published refs, developer resources and minimal task summary, verification outcome, commit and delivery reference. Journal cleanup and safely retry partial removal. Later PR revisions start fresh from the then-current PR head.

## Testing Decisions

Use the agreed Studio browser journeys and authenticated Studio HTTP integration tests with temporary real Git repositories, restart simulations and controlled runner, review and delivery services. Follow studio-targets.browser.mjs, studio-questions-repair.browser.mjs and studio-targets.test.ts. Add independent coverage. Observe UI events, resulting files, refs, index, history, dispatch counts and durable outcomes across restarts. Include synthetic secrets and execution sentinels. No live Docker, provider or GitHub claims.

## Out of Scope

Greenfield projects, alternative solutions, restore UI, new repair algorithms, actual independent review, conflict resolution, local delivery, push, PR creation, merge and PR follow-up automation. No changes to protected tests.

## Further Notes

[Phase 2 discussion](https://github.com/pminhtaiii/slop-loop/issues/643) and [release boundaries](contracts/decisions.md).
