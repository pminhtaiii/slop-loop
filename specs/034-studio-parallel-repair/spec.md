# Studio parallel repair

## Problem Statement

A developer asks Studio for one fix. Today the Coder also proposes the plan. Splitting work across coders can lose the starting state, overwrite a collaborator's changes or produce a broken result from two passing submissions. A generic “Working” line gives the developer little reason to trust or interrupt the run.

## Solution

One Investigator explains the diagnosis and proposed fix in Unified Chat. Studio coordinates up to two independent coders behind that approval, integrates their work privately and delivers one verified result. A compact line names the actual work. Expanding it reveals who is doing what, what is waiting and why.

## User Stories

1. As a developer, I want an evidence-backed diagnosis and one understandable proposal so I can decide whether the fix is right.
2. As a developer, I want small repairs to keep working with one coder so that parallelism adds no mandatory setup.
3. As a developer, I want each coder confined to its assignment so my checkout and other work stay intact.
4. As a developer, I want independent work to run together, even in separate copies of one file, so I wait only for real dependencies.
5. As a developer, I want changes integrated and checked as they arrive so dependent assignments can start safely.
6. As a developer, I want failed combinations and conflicts diagnosed and repaired without losing submissions or silently changing my approved fix.
7. As a developer, I want interrupted work to resume once or explain why it cannot so I can trust the reported progress and spend.
8. As a developer, I want both independent reviewers to inspect the exact combined change before delivery.
9. As a developer, I want one natural progress line in my language with optional detail so I can follow a repair without reading a scheduler log.
10. As a developer, I want accurate status even if wording generation fails or arrives late.
11. As a developer, I want one local result and a clear explanation if work stops, without granting publication rights.

## Implementation Decisions

### Plan once and revise with evidence

Extract planning incrementally into a standalone Investigator (src/agents/investigator/). Keep the existing repair graph, Coder and Reviewer locations. Give the Investigator its own role, prompt and bounded context. Reuse admitted model routes, permitted repository reads, search and host-controlled reproduction evidence. No direct edits, Git actions, approvals or dispatch. Preserve baseline and test protection rules. If evidence is insufficient, clarify or hold without inventing a cause.

One structured response contains the existing fix plan and an execution plan. Show only evidence, diagnosis, strategy, locations, proposed changes and verification for fix approval. Keep developer decisions bound to the current task and exact fix. Rejection waits for direction. Preserve existing approval, clarification and material replan rules. A material change to diagnosis, suspected locations, strategy or scope requires fresh approval before edits and consumes one of at most three task-wide material replans. Stop incomplete before a fourth. No reset on restart.

Bind each execution revision to the approved fix identity, capture and prior revision. Require unique stable assignment IDs, concrete objectives, exact permitted repository-relative write paths, acceptance/check references and predecessor IDs. Reject malformed, empty, cyclic, duplicate or dangling graphs, missing coverage of required work and scope expansion before dispatch. Treat ambiguous independence as sequential. A single assignment exercises the normal repair path. Keep runtime progress separate from plan versions. Retain evidence references and recheck stale inputs on targeted reinvestigation.

### Concurrency and ownership

Phase 6 proposes one narrow exception to Phase 2 task-wide writer serialization and the existing one-worktree setup limit. Only after separate release and explicit host policy admission may the trusted host create additional detached assignment worktrees with independent indexes and task-private refs under refs/studio/. Serialize writes within each checkout and serialize shared Git metadata, reservations, journal transitions, private ref updates and integration per task. Only isolated assignment work may overlap. Without permission deny extra effects before creation and retain the existing single-writer route when eligible. Never pass shared Git metadata, history or host paths to agents or runners. Retire each worktree and private ref only with matching ownership and completion receipts, no outstanding use and unchanged expected state. Hold ambiguous or dirty resources for recovery.

Use the trusted local capture and private checkpoint machinery. Reserve a clean, distinct registered worktree per writer at the exact verified private integration commit (initially the admitted capture). Bind task, run, assignment, revision, checkout, base commit and tree before editing. The visible integration branch remains pinned until delivery. No fetch, developer checkout mutation or direct model Git access. Enforce ownership at write admission and again on the full submitted delta including both sides of renames, modes, deletions and new files. Reject escapes, aliases, symlinks, protected edits and uncertain checkout identities. Isolate runner writes and dependencies so processes cannot affect another checkout or shared Git metadata.

Adopt contributor ownership semantics. Active and blocked assignments reserve paths within their checkout. Independent assignments may edit the same path in distinct verified worktrees. Before handoff an active coder may request exact additional paths with a reason. Atomically validate scope, isolation, permissions and competing ownership, record time and reason and update the assignment revision. Reject stale or conflicting requests without partial grants. Never infer independence solely from paths.

Schedule ready work by default up to two concurrent coders and any tighter limits. Reserve capacity and spend atomically under shared task budgets, including model calls, time, repair rounds and restarts. Use stable plan order to break ties. Recompute on accepted events. A blocked writer retains ownership but consumes no running slot. Dependents start only from a verified private tip containing all accepted prerequisites. An unrelated slow writer need not finish first.

### Integration and recovery

A distinct merger serializes ready handoffs. Check identity, exact base ancestry, submission commit and tree, scope, ownership and hashes. Integrate only the assignment delta onto the current verified private tip. Accept a stale sibling base only with proven ancestry, unchanged prerequisites and compatible edits. Preserve both changes, reject duplicates and hold unexpected drift. On a clean fixed candidate exercise the original reproduction where applicable and required checks. For intermediate work, define assignment checks and expected outstanding baseline failures in advance. Only a passing assignment with no unexpected combined failures advances the private tip. Never waive a final required check.

On a conflict requiring judgment or unexpected combined failure keep the last verified tip, submissions and evidence. Report expected and observed behavior, affected identities and reproduction steps. Hold affected dependents. Independent work may continue. The orchestrator routes an authorized repair to a coder against the current verified tip with the conflicting submissions as context. The merger cannot rewrite behavior or weaken criteria. Charge corrections against existing task limits. Reverify the new candidate. On exhaustion report incomplete with remaining blockers.

A new dependency pauses affected work. The Investigator can revise the execution plan alone within the same approved fix. Validate the complete replacement against current state, supersede affected leases and invalidate changed assignments and downstream evidence. Preserve unaffected work only with proven compatible inputs. If integrated work is invalidated, rebuild privately from the last unaffected verified ancestor and recheck retained deltas. Hold ambiguous recovery. Material changes pause all new writes until renewed approval. Never silently expand scope.

Journal scheduling, reservations, checkpoints, handoffs, integration and outcomes durably with unique operation IDs and expected state versions. On interruption or stop fence late events, stop new effects and reconcile each operation against exact recorded identities, refs, trees and receipts. Resume once only on proven state and existing authority. Unknown provider or write outcomes hold for reconciliation without repeat billing or blind retry. Preserve evidence and developer work. Follow existing workspace retention and authorized cleanup policy.

Recovery inspects state without calling a model or restarting work. Actual resumption requires explicit user action, fresh authority and unchanged approval holds.

### Final result

Freeze the final clean combined revision. Repeat full required checks and reproduction. Obtain independent read-only Standards and Spec reviews of the full capture-to-result change with current evidence. Preserve finding identity across repairs, then recheck and repeat both reviews. Any stale, missing, failing or blocked result prevents delivery. Reuse the existing local delivery path with its applicable authority, inherited-work accounting, equivalence checks and single receipt. Never expose private checkpoint ancestry in the delivered commit. No authority to publish follows from ownership.

### Unified Chat

Use compact prototype A. Keep the current thread, sidebar and composer. One collapsed activity line updates in place. Expand it for ordered, accessible role, objective, waiting reason, status and permitted evidence summaries. Preserve expansion across updates. No scheduler graph or worktree paths in the approval view. Keep authoritative decisions, failures, stop controls and the final result visible independently. Restore the latest confirmed state on reload.

Use the existing bounded specialist commentary channel for natural English and Vietnamese text. Prefer suitable commentary from the current admitted turn. When missing, permit one small, optional, metered wording request per distinct visible transition under explicitly enabled host policy. Coalesce simultaneous activity before dispatch. Supply only locale, approved safe task description and allowlisted current activity facts. Exclude raw code, paths, prompts, logs, credentials and private reasoning. No tools, workflow authority or required dependency on model availability. Bind the reply to task, run, plan, event and locale. Use an isolated short deadline within remaining budgets and never delay repair. Display immediate localized, work-specific fallback. Reject stale, unsafe, unsupported, overlong or contradictory wording. Render plain text only. The host owns counts and outcomes. No request on replay or retry after ambiguity. Disable additional calls when policy, accounting or privacy cannot be established.

For example, “Checking when discounts expire and adding checkout tests” should change to “Retesting totals at the exact expiry time” as work changes. These examples describe intent. Tests evaluate grounded meaning and state rather than exact sentences.

## Testing Decisions

Use the agreed Unified Chat browser and authenticated Studio HTTP seams on the normal host with temporary real Git repositories and controlled provider and runner responses. Follow the existing thread-activity, thread-outcome and task-checkpoint integration journeys. Observe visible state, authorization, effects and persisted behavior through restart. Independently inspect commits, refs, trees, index and developer bytes. Use barriers for ordering and crash injection, count model calls and effects, and check denial paths. Add independent tests only. Preserve protected E2E assets. Controlled evidence cannot establish live model quality or production isolation.

## Out of Scope

Multiple unrelated tasks sharing a writable workspace, general agent migration, new remote publication or CI behavior, live model evaluation, editing protected tests and automatic merge.

## Further Notes

Wayfinder [Phase 6](https://github.com/pminhtaiii/slop-loop/issues/647) under #641. See [decisions](contracts/decisions.md) and [parallel coding rationale](../../docs/adr/0010-studio-parallel-coding.md). Except for the proposed host concurrency exception, keep the existing Phase 2 checkpoint, Phase 3 review and Phase 4 delivery contracts. Phase 5 can proceed independently.
