# Separate local delivery from permission to publish inherited work

For [Wayfinder Phase 5](https://github.com/pminhtaiii/slop-loop/issues/646), a developer may use unfinished work as repair context without consenting to share it. Studio should automatically create the isolated integration branch and deliver ordinary verified repairs there, preserving the original checkout and existing sensitive-action gates. This design revises the Phase 4 approval experience and does not change current runtime permissions.

## Consequences

Exclude inherited work from the publication candidate by default. Selecting entire files can expose unrelated edits in the same file. Compare the captured starting state with the reviewed result and reconstruct the repair against the intended publication base when needed. Inspect the outgoing changes and history before pushing.

A clean merge can still leave a dependency on unpublished code. Repeat verification and both reviews for changed candidates unless the existing equivalence rules establish that the evidence still applies. Permission to prepare a publication candidate does not grant general authority to resolve conflicts.

Apply the same rule to inherited work from a developer, another agent or an unknown author. If Studio cannot separate the repair cleanly, or separation would require rewriting the repair, pause before resolving the conflict. Show the affected files, explain the uncertainty and ask the developer to approve a specific next action. Preserve the local result while waiting.

When a required change can be identified, offer to include that exact change with permission. Otherwise let the developer clarify scope, take over or keep the repair local. Approval to resolve a conflict does not authorize publishing unspecified edits. Withhold publication until the outgoing changes are understood, verified and approved.

## First publication from Studio

For v1, a developer who requests a PR gets a draft by default. The trusted host uses the developer's existing GitHub CLI authentication. Local delivery remains available without GitHub. Present one approval for the exact outgoing changes, destination, push and PR creation. Declining leaves the repair local.

## Where publication ends

Phase 5 ends when Studio confirms the requested PR and links it in the session summary. A confirmed PR can have merge conflicts or pending checks. Do not wait for CI, attempt remote conflict resolution or merge. If creation is blocked, report the last confirmed operation and preserve the local result. The developer can request follow-up in the same session or a new one.

If a push succeeds and PR creation fails, report the pushed branch. If GitHub's response is inconclusive, say that the outcome is unknown and stop. Defer automatic retries, publication recovery across restarts, and updates to an existing PR. Existing local task recovery remains unchanged.

[Phase 6](https://github.com/pminhtaiii/slop-loop/issues/647) covers file ownership among concurrent coders and the merger's integration of their submissions. A coder's assignment to a file never grants permission to publish the developer's existing edits in it.
