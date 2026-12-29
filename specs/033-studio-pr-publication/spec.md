# Studio PR publication

## Problem Statement

After a verified repair, the developer must currently approve routine local delivery and manually determine which commits and edits are safe to share. A file can contain both the fix and unfinished work. Publishing the integration branch directly can expose unrelated history even when the visible diff looks right.

## Solution

A request to fix a bug ends with a verified repair on the task's isolated integration branch. A request to also open a PR adds one publication decision in Unified Chat. Studio prepares one reviewed commit, shows what would leave the machine and opens a GitHub draft PR after approval. The final message links directly to the confirmed PR. Local work remains available if publication stops.

## User Stories

1. As a developer, I want routine isolated setup and delivery to proceed without extra clicks so that I can leave a repair running.
2. As a developer, I want sensitive operations and uncertain task state to retain their existing safeguards so that automatic delivery cannot bypass a hold.
3. As a developer, I want local repairs to work without GitHub or network access so that a fix alone stays local.
4. As a developer, I want Studio to infer an unambiguous remote and base while respecting explicit destinations so that I rarely need to configure Git.
5. As a developer, I want to inspect and adjust the proposed destination, changes and PR text so that I know what will become visible.
6. As a developer, I want the PR to contain only the intended repair so that private checkpoints, other commits and unfinished edits stay local.
7. As a developer, I want to decide what to do with inseparable edits regardless of authorship so that Studio never guesses what it may share.
8. As a reviewer, I want the actual proposed revision verified so that a clean Git operation cannot hide a broken repair.
9. As a developer, I want a single approval for a specific push and draft PR so that I can decline without losing the local result.
10. As a developer, I want a concise summary with the real PR link so that I can review it on GitHub in a new tab.
11. As a developer, I want to know what succeeded when publication stops so that I can act without guessing or causing duplicate writes.

## Implementation Decisions

### Local delivery

Extend the [Phase 4 workflow](../032-studio-local-delivery/spec.md) only for ordinary eligible repairs. Retain per-task source choice, isolated capture, existing edit permissions, risk checks, merger, required verification, independent Standards and Spec review, and original checkout protection. Use host policy to authorize creation of a fresh owned integration branch and guarded delivery to its expected unoccupied tip. Record policy authority separately from a human decision, bound to the authenticated task, operation, project, source, exact candidate and destination as applicable. Preserve legacy human-approved receipts and replay checks. Hold changed, occupied or unowned targets. Do not weaken approval for sensitive changes or claim delivery without a matching receipt.

### Intent and preview

Only explicit PR intent for this repair enters publication. A fix, commit request or ambiguous wording alone never authorizes remote writes. Clarify a possible PR request before preparing it. Keep publication separate from local success. Start from an authenticated confirmed delivery with retained provenance, including Phase 4 receipts after scratch cleanup. If proof is missing or stale, stop with the local result.

Use the trusted host's existing GitHub CLI session for GitHub.com. Never prompt for credentials in chat or supply them to models or target code. Resolve an explicit project remote first, otherwise an unambiguous origin or sole GitHub remote. Verify fetch and push identities, authenticated account, repository visibility and permission. For the base use explicit instruction, then the selected source branch's configured gh-merge-base, then the GitHub default branch. Never silently substitute a missing explicit or configured target. Ask when identity or destination is ambiguous. Use an existing same-repository base and a fresh, valid, nonprotected head. No forks or direct base writes.

Show a short inline question in the existing thread with repository, visibility, account, head, base and draft intent. Expand for exact outgoing diff and history, checks, inherited changes, title and description. Allow edits to supported destination and text before approval. Recompute the affected preview and discard stale decisions. Keep only the project name beneath the composer. No standalone GitHub panel.

### Publication candidate

Follow [ADR 0009](../../docs/adr/0009-studio-publication-scope.md). Compare the captured start with the reviewed result. Prove the candidate is exactly one commit parented to the pinned remote base with only the admitted delta. Reuse a matching revision or reconstruct in isolation. Check the resulting tree, outgoing ancestry and PR comparison, including modes, additions and deletions. Never stage the developer checkout or push a private ref. Hold an empty or unexplained diff. Treat pre-existing changes from developers, other agents and unknown authors alike.

Automatically exclude separable inherited work. If separation conflicts, would require rewriting the repair or reveals an unpublished dependency, pause. Explain the affected changes and offer inclusion of an identifiable required subset, keeping the work local or manual takeover. An explicit decision applies only to the shown resolution. If the subset cannot be proven, withhold publication. Preserve local evidence and never take automatic corrective coding steps for a publication conflict. Reuse verification and review only with proven [Phase 3 equivalence](../029-studio-review/spec.md). Otherwise repeat required checks and both reviews against the outgoing candidate before offering publication.

### Publication boundary

The orchestrator requests operations from the trusted host. Only an authenticated current approval covers the exact push and draft creation together. Bind the task, operator, account, repository, visibility, head, base and tip, outgoing commit, evidence and PR text. Recheck before effects. Hold drift and require a refreshed decision. Decline keeps delivery local. Serialize the operation, consume approval once and prevent duplicate submissions. Preserve existing task pause and rejection rules.

Use bounded host operations with validated arguments and no repository-controlled hooks or arbitrary agent commands. Create only the approved new remote branch with a create-only condition. Confirm its tip and destination before explicitly creating a draft against the approved base. Do not let the CLI select a different target, fork or push implicitly. Confirm PR identity, URL, draft state, base and head against trusted GitHub results. Link only the matching HTTPS GitHub PR in a new tab with opener isolation. Summarize the fix, checks actually run, review outcome, local branch and limitations in one response. End on confirmation even if CI is pending or mergeability is unknown.

Report the last confirmed step and distinguish rejection from an unknown outcome. Never claim a PR from model text. Keep the remote branch if creation fails after the push. Stop on uncertainty without retry, rollback, deletion or unattended resumption.

## Testing Decisions

Use Unified Chat browser journeys and authenticated Studio HTTP through normal host composition. Follow the existing task-local-delivery and task-delivery-summary fixtures. Use temporary real Git repositories, a local bare remote and controlled GitHub CLI, provider and runner responses. Map the simulated GitHub identity to a bare remote only in the test harness. Exercise real Git history, index, refs and pushes. Independently inspect outgoing objects, preserved working bytes, actions, receipts, PR arguments, rendered messages and link behavior. Add separate coverage and preserve protected E2E assets. Controlled tests cannot establish live GitHub authentication, provider quality or production service behavior.

## Out of Scope

General repository workflow discovery, push-only workflows, ready-for-review publication, forks, parallel writer scheduling, automatic conflict repair, updates to existing PRs, publication restart recovery, automatic retries, CI monitoring, review feedback and merging. Existing local recovery remains intact.

## Further Notes

[Wayfinder #641](https://github.com/pminhtaiii/slop-loop/issues/641) · [Phase 5 #646](https://github.com/pminhtaiii/slop-loop/issues/646) · [Authority and assumptions](contracts/decisions.md). Phase 6 owns multi-writer coordination. Phase 7 owns post-publication behavior.
