# Studio PR follow-up

## Problem Statement

After Studio opens a draft, a developer has to watch checks, separate regressions from approval holds and reconcile review comments with a moving branch. On [PR #636](https://github.com/pminhtaiii/slop-loop/pull/636), a successful CodeRabbit check followed three inline comments. A green check alone would have hidden work from the developer.

## Solution

Follow a confirmed Studio draft in Unified Chat. Show progress without polling a model. Investigate actionable evidence, ask for one scoped repair decision and verify the updated revision. Settle feedback before handing the PR to developers. End the watch at handoff.

## User Stories

1. As a developer, I want my confirmed draft watched automatically so I can continue working.
2. As a maintainer, I want results tied to the current commit so a late green run cannot clear a newer failure.
3. As a developer, I want to see which checks are missing, optional or waiting for my approval so I can unblock progress.
4. As a developer, I want unrelated failures distinguished from regressions so the agent leaves CI policy alone.
5. As a reviewer, I want human and automated feedback considered together so duplicate reports result in one correction.
6. As a developer, I want conflicting advice explained so I decide disputed findings.
7. As a developer, I want one proposal for related findings so I can approve a bounded repair or keep monitoring read-only.
8. As a developer, I want to stop or resume watching after interruptions without losing evidence or duplicating work.
9. As a developer, I want verified corrections pushed to the existing PR while preserving other contributors’ changes.
10. As a maintainer, I want repair attempts bounded across revisions so repeated failures return to me.
11. As a reviewer, I want a specific evidence-backed reply for each verified correction so I can inspect it.
12. As a developer, I want a reviewed, green draft promoted once so I can own subsequent review and merge.
13. As a developer without CI, I want an honest local-only handoff so I understand what was verified.
14. As a developer, I want explicit follow-up after handoff so later feedback can be handled on demand.

## Implementation Decisions

### Observe the draft

Extend Phase 5 only after a confirmed publication receipt. Preserve its local result and PR link. The orchestrator attaches one durable watch per trusted project, repository and PR. Bind task, operator, account, visibility, base and head refs and tips. A trusted host using existing GitHub CLI credentials reads checks, commit statuses, PR state, reviews, inline threads and conversation comments with bounded calls and complete pagination. Keep credentials and untrusted commands outside model and target processes. Render changes inline with links and evidence, never raw secrets. Poll every 15 seconds for ten minutes per window by default, both configurable with positive finite bounds. No model calls for polling. Coalesce overlapping reads and discard superseded results.

Recheck identity and tips around collection and before decisions and effects. A new tip invalidates old readiness, proposals and approvals. Follow it read-only, retaining history and reassessing still relevant feedback. Hold on retargeting, ambiguous identity, inaccessible or incomplete data. No inference from unrelated latest runs. Select the latest unambiguous attempt for each expected producer and job on this SHA. Include repository-required checks and applicable engineering jobs even when optional. Missing expected, failed, cancelled, unknown or unexplained skipped checks prevent readiness. Require trusted configuration evidence of nonapplicability for exclusions. Only confirmed absence of configured and expected CI permits local-only readiness. If discovery is inconclusive, explain the missing evidence and wait.

A running review check waits like any other check. Never request a provider or add a grace timer. An explicitly optional, unrequested skipped review need not run. A successful review check can leave findings. Refresh feedback after checks settle and before acting. Timeout never grants readiness.

For the no-CI exception require an explicit, versioned declaration by the authenticated project owner in trusted host policy for this repository and base tip. Bind it to the observation, revalidate before handoff and show its source. Require complete successful discovery of required checks, applicable workflows and live statuses with no contrary evidence. Any configured or observed engineering check overrides the declaration. Empty results alone, stale policy and denied reads always hold.

### Decide what to fix

Deduplicate by stable source IDs and versions. Retain individual links when grouping the same cause. Treat external content as untrusted evidence. Prioritize explicit human requests and evaluate all findings against code, scope and requirements. Distinguish informational comments from actionable requests, including review summaries without inline threads. A changed request reopens assessment. Show conflicting evidence and require an authenticated developer disposition for disputed findings from any author. Never silently dismiss, approve on behalf of others or override a GitHub block.

Use bounded read-only investigation of changed evidence under existing provider, accounting and redaction controls. Explain in-scope regressions, unrelated baseline failures, infrastructure faults, flakiness, policy holds and unknowns. Suggest at most one developer-run retry per affected attempt for transient failures. Await evidence, never change CI, sign off or rerun jobs automatically. Collect related findings until settlement or window end. Show unresolved checks and a single scoped proposal for known corrections. An incomplete observation cannot authorize writes. Monitor-only allows reports and diagnosis without effects. Default supervised mode offers approval. No unattended repair.

### Recover and repair

Persist watch identity, last observations, evidence versions, outstanding holds, decisions, round ledger and effect receipts in authoritative host state. Serialize transitions per PR across sessions. Stop cancels future dispatch and invalidates unused approvals. Explicit resume opens a fresh window. On restart reconcile active watches read-only before resuming within the remaining window. Expiry retains state for explicit resume. Preserve pauses, declined decisions and exhausted budgets. Closed or merged PRs end observation. Explicit follow-up on the same still-open Studio PR after handoff revalidates identity and starts a new observation window without resetting the budget or demoting a ready PR.

One authenticated approval covers only the shown findings, scope, destination, permitted checks, isolated edits, commit and existing-branch push. Show any reply and resolution permissions separately in that decision. Bind all to current evidence and pinned identities. Consume once at repair start. Enforce independent sensitive-action gates. Rejection, scope expansion, drift or a stale request cannot dispatch new work. Reserve one round atomically per approved attempt, three per PR by default across sessions and pushes. Failed starts after reservation count. Only a new decision can authorize another attempt. Exhaustion blocks further repairs and returns the history to the developer. Clean results may still proceed. Observation, investigation, waiting and developer reruns consume no rounds.

Use existing isolated repair, integration, verification and both internal reviews on the exact outgoing candidate. Preserve the original checkout and other authors’ history. Require one explained descendant commit directly on the observed head, an approved delta and an atomic expected-old-tip update of the same nonprotected branch. No force overwrite, workflow edits, implicit branch creation or scope expansion. Hold conflicts. Confirm the resulting PR and SHA. Carry only explicitly approved thread actions to that confirmed successor, subject to fresh checks and thread identity. Restart observation for that SHA.

For every remote write journal intent before dispatch and record the confirmed result. On lost responses or interruption reconcile against remote evidence before proceeding. Never replay uncertain operations. Report partial outcomes and require manual resolution if attribution is ambiguous. If a remote operation cannot be conditioned on the head, serialize locally, recheck immediately before and after and surface any race for manual reconciliation without claiming success or undoing others’ work.

Approval and restart rules take precedence throughout. Checkpoint and pause the entire task during approval, including polling, model calls and investigation. On rejection cancel available work, record outcomes and wait for explicit resume, revision or termination. Never substitute an equivalent action. After restart only unheld active read-only observation resumes automatically. Require explicit authenticated resume and fresh validation before model dispatch, interrupted repair or remote effects.

One decision covering a future commit and push requires the narrow exception in contracts/decisions.md. Without that release keep exact-state approval gates. Before committing show the actual files, diff summary, verification and proposed message. Before push show the exact revision, remote and destination. Require current approval for each gated operation or hold. Even under the proposed exception enforce the approved file set, message, correction scope and destination, show final evidence and hold any unexplained difference for fresh approval.

### Settle and hand off

After relevant verification and current checks pass, reply once per authorized, still-current addressed finding with the commit and verification evidence. Resolve only the specific unchanged thread after confirming the reply. Refresh after each effect. Hold edited, disputed, unsupported or unauthorized operations for developer action. For comments without resolution support require a confirmed response or explicit human disposition. Preserve history and never bulk-resolve.

For supervised drafts, disclose automatic promotion in the watch summary. Require a fresh complete snapshot, current local verification and both internal reviews (or proven Phase 3 equivalence), passing applicable checks, settled actionable feedback, no pending developer holds and confirmed absence of conflicts or other GitHub blockers except draft status. If the tip changes externally, obtain fresh evidence through existing authorized verification or hold. Monitor-only reports eligibility without writing. Recheck immediately before marking ready and confirm the same PR, head and non-draft state. Report any newly triggered checks in that confirmation, with their actual state. End monitoring immediately on confirmed transition, external promotion or completed explicit follow-up. Report external promotion separately without certifying readiness. Summarize checks, limitations, decisions, unresolved concerns and PR link. No merge or polling after handoff.

## Testing Decisions

Add independent Unified Chat browser journeys and authenticated Studio HTTP tests through normal host composition. Follow Phase 5 publication and Phase 6 recovery fixtures with temporary real Git repositories, a bare remote, controlled GitHub CLI, provider and runner responses, clock and interruption barriers. Assert visible transitions, real refs and working bytes, persisted results and exact counts of reads, model calls and writes. Include stale credentials, duplicate commands, lost responses and interleaved commits. Preserve protected E2E assets. This establishes controlled behavior only.

## Out of Scope

Implementation in this planning batch, live GitHub acceptance, dedicated provider integrations, CI edits, automatic sign-off, auto-merge, arbitrary existing PRs, perpetual background service and additional publication destinations.

## Further Notes

[Phase 7 #648](https://github.com/pminhtaiii/slop-loop/issues/648) under [#641](https://github.com/pminhtaiii/slop-loop/issues/641). See [decisions](contracts/decisions.md). Phase 5 publication and Phase 6 repair are prerequisites on main. Contributor tooling supplies examples only. Its standing permissions, advisory unresolved comments and fixed check names do not transfer to Studio.
