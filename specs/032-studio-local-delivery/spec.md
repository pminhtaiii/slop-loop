# Studio local delivery

## Problem Statement

A developer asks Studio to repair payment validation while editing the same function. Their current branch also contains unrelated commits. A clean checkout alone cannot establish the intended starting point. Applying a patch in place can overwrite work, and a green test badge cannot explain which version passed.

## Solution

Start a separate integration branch for every independent repair. Let the developer choose whether unfinished work belongs in the starting state. Deliver the verified, reviewed result on that branch, with a conversational explanation and inspectable evidence. Leave the original checkout alone throughout.

## User Stories

1. As a developer, I want a silent request on a clean feature branch to start from local main so that unrelated commits stay out.
2. As a developer, I want to choose between main and my working changes when my prompt is silent so that I control unfinished work each time.
3. As a developer, I want to request my committed branch without pending edits or include eligible saved work so that Studio can reproduce a branch-specific bug.
4. As a developer, I want plain-language source instructions interpreted alongside repository inspection so that ordinary starts need no extra setup.
5. As an operator, I want uncertainty, cancellation and repository changes handled before writes so that an outdated choice cannot start work.
6. As a developer, I want the combined repair checked and independently reviewed so that the delivered branch contains exactly the accepted result.
7. As a developer, I want to keep editing during repair so that conflicting or independent changes in my checkout survive.
8. As an operator, I want interruption and concurrent branch movement handled without duplicate commits or lost work.
9. As a developer, I want a concise explanation of the outcome, evidence and limitations with details on demand so that I can judge the repair.
10. As a developer, I want completed scratch space reclaimed while my delivered branch and evidence remain available after restart.
11. As a developer, I want an explicit continuation to reuse the delivered branch with fresh checks so that subsequent fixes build on the right revision.

## Implementation Decisions

### Start and selection

Use the authenticated Studio local repair flow for an existing Git project. Preserve existing onboarding, question and issue routes. Opening, classifying and previewing are read-only. Show the resolved source before start. A manual selection works without a model. Use these sources for a new task:

| Source | Captured inputs |
| --- | --- |
| main | Pinned local refs/heads/main commit and tree. Never fetch or silently substitute another ref. |
| current branch | Named current HEAD and committed tree only. |
| working state | Named HEAD plus the eligible saved working tree under Phase 1 capture rules. Preserve staged and unstaged distinctions in private evidence, including deletions and eligible untracked files. |

Explicit unambiguous instructions win. With no source specified and a clean checkout use main, even on another branch. With pending staged, unstaged or nonignored untracked work ask once per decision between “Start fresh from main” and “Include my current work”. No remembered preference. Cancel without setup. If main is missing request an available explicit source. Hold conflicting instructions, unresolved merges, detached or unborn HEAD, unsafe inputs and unsupported repositories with a reason and safe next step. On failure to reproduce on main explain and offer a fresh choice, never silently switch. Preserve existing non-Git flows outside this feature.

Use Decision 2 in permitted Auto intake. Extend the existing intent, scope and completeness questions with a validated source choice (main, current branch, working state, unspecified) in one request alongside independent read-only Git inspection. Keep issue-pilot schemas isolated. Send permitted prompt text only. Require finite normalized probabilities, a unique highest matching answer and at least 0.90 confidence as an initial routing threshold. Require affirmative unambiguous source wording for a specific choice. Negation, conflicting signals, unsupported wording, low scores, malformed output, denial, timeout or budget exhaustion require manual confirmation of intent and source before setup. Preserve existing repair gates and accounting. Discard cancelled or superseded results. Never infer write permission from scores.

Bind the selection to operator, project identity, prompt revision, observed source refs and relevant file/index fingerprints. Recheck under exclusive setup control before capture and ref creation. On drift refresh and require a new decision. Reject unsafe or unrepresentable snapshots without copying excluded contents. No staging, resetting, stashing, switching or writing developer files, index, HEAD or existing developer refs. Only controlled shared Git metadata for task objects, refs and isolated worktrees may change.

Compare the selected commit's tracked entries to the admitted snapshot before any setup write. Hold if a tracked file, mode or object cannot be safely represented, including a tracked artifact excluded by capture policy. Only an eligible deletion explicitly recorded in an authorized working-state capture can explain a missing tracked path. Never treat filtering as a deletion. Before advancing the branch independently reconstruct the expected tree from the pinned commit, admitted inherited delta and reviewed task delta in that order. Require exact equality including paths, modes and object identities. Hold any unexplained difference.

### Integration and delivery

Use the Phase 2 trusted host, private capture and isolated linked worktree. After applicable authorization create a unique local integration branch under refs/heads/studio/ for the task at the selected committed source using create-only semantics. Keep the working snapshot, intermediate commits and checkpoints private under refs/studio/. Work on the isolated candidate, leaving the integration tip at its starting commit until delivery. Record ownership and warn that local branches and shared objects can expose inherited work through bulk pushes. No upstream tracking. Branch collision holds without overwrite. A branch name alone never proves ownership.

The orchestrator owns the integration target. Feed the merger the scoped coder handoff and exact starting snapshot. Integrate the admitted delta in isolation and verify the combined behavior against the original reproduction and required checks. Reuse Phase 3 Standards and Spec review on the same full task diff. A finding returns to the coder through the orchestrator, followed by fresh checks and both reviews. Hold on missing, failed or stale evidence, open blockers or exhausted limits. No reviewer writes. One writer suffices here. Parallel writer scheduling belongs to Phase 6.

Keep the Phase 2 private verified commit separate. Build a single local delivery commit directly over the selected source commit, with the exact approved result tree and no private checkpoint ancestors. Preserve the source-to-capture and capture-to-result differences separately, including overlapping hunks. Disclose inherited edits and branch divergence before approval. Require authenticated, revision-bound approval for new branch creation and for the exact delivery commit and ref update, including files, diff, proposed message, checks, inherited work and destination. Retain existing risk and edit gates. Prove Phase 3 equivalence across reconstruction or repeat checks and both reviews on the final candidate before delivery. Never transfer commit-specific approval. Refuse if the approved tree cannot be represented safely. See [authority](contracts/decisions.md).

Advance only the owned, unoccupied integration ref from its expected tip under exclusive control after checking all worktrees. Journal intent and reconcile by operation, task, project, prior tip, target, tree and receipt. Acknowledge once on exact proof. Hold ambiguity, lost permission or unexpected changes without replay or reset. Record a durable local receipt before reporting success. Developer edits after capture, even to the same line, never enter the candidate. Show divergence without attempting reconciliation. No local application, patch fallback or automatic synchronization.

### Session and lifecycle

Persist the evidence needed for a single adaptive chat summary with the receipt. Describe the outcome, important changes and locations, checks actually run, significant review corrections, limitations and local branch. Keep trivial responses short. Identify inherited work when relevant. Offer Review for authorized diffs, source, checks and verdicts. Derive claims from trusted records, omit unsupported detail and use a factual fallback if rendering fails. Show the last confirmed milestone, blocker and safe next step on incomplete work. No success from a model message. Reopen without duplicate messages or re-execution.

After a matching destination receipt and existing cleanup permission, retire only clean, idle, owned scratch worktrees and eligible private refs using Phase 2 recovery rules. Keep the integration branch, receipt, summary inputs, authorized review evidence and provenance independent of scratch. Hold dirty, active, ambiguous, failed, paused or pending-publication work. Never auto-delete an integration branch. Explicit continuation starts a new isolated run from the unchanged retained tip after checking ownership, availability and permissions. Preserve prior evidence and inherited provenance. Use fresh verification, reviews and approval before advancing that same branch. Hold moved, missing, occupied or ambiguous branches. Independent requests always get a new branch.

## Testing Decisions

Use Studio browser journeys and authenticated HTTP against temporary real Git repositories with controlled model and runner responses, following unified thread outcome, task checkpoint and Studio review tests. Exercise the normal host composition. Independently inspect refs, ancestry, trees, index entries, working bytes, receipts, visible outcomes and effect counts across restart. Use controlled barriers for concurrency and interruptions. Include negative controls for stale authority, unsupported results and changed sources. Add independent tests without editing protected E2E assets. Controlled tests establish neither live model quality nor remote delivery. No implementation tests run during planning.

## Out of Scope

Writing back to the original checkout, storing preferences, automated branch deletion, parallel writer policy, live provider evaluation, pushing, PR creation and merging. Phase 5 must separately authorize publication targeting main and assess inherited changes. A local receipt never implies publication.

## Further Notes

Wayfinder #641, Phase 4 #645. This plan supersedes the proposed in-place conflict resolution for this workflow. See tickets 01–05 and the decision record for release boundaries.
