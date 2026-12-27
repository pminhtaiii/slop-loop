# Independent review of Studio repairs

## Problem Statement

Passing checks alone can hide a broken API or a missed requirement. Repeating a complete review after each correction wastes context and budget.

## Solution

Show independent Standards and Spec results for the exact checked local repair. Give the coder one bounded assignment and return corrections to the same two reviewers. Keep completed work across interruptions. See [authorization](contracts/decisions.md) and [Phase 3](https://github.com/pminhtaiii/slop-loop/issues/644).

## User Stories

1. As a developer I want two independent assessments of the entire repair so that passing tests cannot hide a defect.
2. As a developer I want to resume each review separately so that an interruption does not repeat finished work.
3. As a developer I want one bounded correction assignment so that overlapping findings cannot cause endless retries.
4. As a developer I want both reviewers to retain their context and inspect each correction so that a fix cannot silently break another requirement.
5. As a developer I want to preserve valid review evidence across a squash so that a history-only change does not waste a review.

## Implementation Decisions

### Review the checked change

Extend the authenticated Studio handoff from feature 028 after all required checks pass. Reuse UC-06 admission, validation, provider accounting and the existing repair and checkpoint owners. Bind operator, selected project, task, captured starting tree, checked tree and revision, required checks and results, requirements, scope, conventions and approved read limits. Revalidate under the task owner's fencing before each effect, result acceptance and completion. Refuse missing or stale authority, reservations, required evidence or limits before dispatch. Browser input cannot supply trust or verdicts.

Start two independent logical sessions through the same reviewer. Allow concurrent work only within reserved limits. Keep separate context, findings and verdicts. Each first pass sees the complete net diff from captured working files to checked files across all checkpoints. Exclude unchanged developer edits even in changed files. Include additions, deletions and renames. Hold unsupported or truncated required changes. No transcript input or GitHub dependency.

Use host-selected bounded reads of relevant source, callers, tests, diffs and task history from immutable admitted snapshots. Record reads and omissions. Enforce path, revision, count, byte and time limits before reads. Deny escapes, secrets, arbitrary commands, test execution, writes and model-directed tool dispatch. Treat repository text as data. Show sanitized results only.

Standards checks architecture, ownership, API usability, trust boundaries and maintainability against project rules. Treat smell heuristics from the contributor code-review skill as advisory unless evidence demonstrates a concrete defect. Spec checks requirements, preserved behavior, coverage and scope. Require validated UC-06 findings with stable role and ID, changed line, side, revision, rationale, impact and resolvable evidence. Errors block, warnings and information advise. Reject the entire affected response on malformed or contradictory output. Never infer a pass from silence.

### Resume and correct

Persist each role's validated progress and result immediately in the private journal. Store safe context references, candidate bindings, dispositions, outstanding operation identity and cumulative usage. Never log raw prompts, hidden reasoning or source bodies. Reopen idle. On explicit Resume revalidate identity, evidence, permission, budgets and operation outcome. Restore only unfinished work from its last durable boundary. Hold uncertain calls for reconciliation. Preserve completed results. Charge attempts including invalid results and retain uncertain usage under existing accounting rules.

After both current results arrive the orchestrator groups duplicate actions without losing IDs or either report. Record evidence for excluding demonstrably unrelated suggestions. A disputed blocker stays open for reassessment or user resolution. No agent debate or silent override. Only the coder edits under existing scoped repair authority. Count one round atomically per unique assignment admitted for execution, never per reviewer, initial implementation or replay. Allow three by default across the task, subject to tighter approved limits. Pause with remaining findings and evidence when further correction is needed beyond a limit. Never auto-extend.

Save corrections and repeat required checks before review. Return each role its own context, prior open findings, updated evidence and delta from its last reviewed tree. Keep the full task diff available within bounds. Each role checks its old findings and new regressions, including a previously passing role. Only that role can verify resolution. Keep the original location and evidence for every prior finding. Require an explicit disposition keyed to the original role and ID with current evidence before resolving it. Silence, missing evidence or unknown IDs never clear a blocker. Validate new findings against changed lines in the reviewed delta separately from these dispositions. If continuity cannot be established, pause with the reason instead of silently starting fresh. Recover through existing explicit controls. Never reuse an old verdict for changed code.

### Current verdicts

The harness requires two current passes, valid checks and no unresolved blockers. At the local readiness boundary compare the saved candidate with the proposed result. Preserve judgments after a squash only with proven identical starting and resulting trees, unchanged substantive inputs, valid authority, revision-independent checks and no changed history dependency. Keep both revision IDs and the equivalence evidence. Never transfer commit-specific authority or fabricate a review for another revision. Hold on uncertainty or unexpected drift. Edits in the developer checkout alone do not change the isolated candidate.

## Testing Decisions

Use the agreed Phase 2 Studio browser and authenticated HTTP journeys with temporary Git repositories, actual local checkpoints and controlled provider and runner responses. Exercise normal host composition, inspect visible status, admitted inputs, effect counts, journal recovery and repository state. Test timeouts, duplicate requests, stale responses, permission loss and exhausted limits without live services. Add independent coverage without changing existing E2E assets. For the three-round scenario explicitly admit a finite controlled profile covering three repairs and four review cycles with both roles, including all calls and tokens. Also exercise the existing lower profile limits without raising them. Controlled tests cannot establish live quality or provider session durability.

## Out of Scope

Delivery, reconciling the developer checkout, actually squashing or publishing, parallel writers, automatic merges, new live execution and production quality claims.

## Further Notes

Ticket 01 supplies checked review results. Recovery, assignment and squash equivalence can each use those results independently. Incremental re-review needs both saved reviewer state and an executed assignment.
