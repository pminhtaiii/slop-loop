# Local project onboarding in Studio

## Problem Statement

A developer has unfinished payment validation and an untracked regression test. They want to ask a question now and request a fix later. They have no GitHub login and do not know the test command. Today a configured repair service can prevent even a readable Studio target from appearing.

## Solution

Add the local Git checkout once. Start a conversation immediately. Studio discovers relevant code and candidate checks on demand. A repair starts from the latest eligible saved work. Ordinary discovery needs no wizard, approval or file selection. If something blocks repair, keep investigation available and identify the smallest safe next step.

## User Stories

1. As a developer, I want to add a local Python checkout and reopen it after restarting Studio so I can start fresh sessions without configuring services.
2. As a developer, I want questions to reflect saved edits even when repair is unavailable so I can investigate without Docker or GitHub.
3. As a developer, I want Studio to infer possible checks and explain their sources so I need no test command on opening.
4. As a developer, I want repair to capture unfinished work including new tests and deletions so the reported behavior remains reproducible.
5. As a developer, I want private inputs and my checkout protected even during concurrent edits so preparation cannot expose secrets or silently mix revisions.
6. As a developer, I want Studio to validate a supported check in isolation and explain missing prerequisites so I know whether repair can proceed.
7. As a developer, I want routine decisions automated and consequential ambiguity explained so I am interrupted only when my input can resolve it.

## Implementation Decisions

### Open and ask

Extend the existing Studio target registry and conversation flow. A trusted host folder picker admits an operator-approved local Python Git worktree with a resolved HEAD. The browser requests selection and receives opaque caller-bound handles, never authority to specify paths, commands or service bindings. Cancellation leaves no record. Persist a minimal operator-scoped profile outside the checkout (stable ID, canonical checkout and file identity, display name, language hints). Reuse the same live checkout on re-add. Distinguish linked worktrees. Revalidate identity and permissions on use. Missing, moved or replaced roots require reselection. Expired or foreign handles cannot dispatch.

Keep discovery bounded by host policy. Opening requires no full index, model call, network, setup, hook, filter, repository code or task copy. Use passive reads that cannot trigger Git helpers or index refresh. Evaluate question and repair availability independently. Keep existing configured and demo targets compatible. On each question bind the admitted current source revision to the existing question service. Refresh stale evidence before answering or report unavailable. Never fall back to another target or silently use older citations. If the question owner is down keep the project available and show retry.

### Discover and prepare

On request inspect permitted manifests, test configuration, CI and documentation as untrusted data. Show provenance and unvalidated status. Only exact host-supported recipes compatible with the project and approved check catalog qualify. Collapse equivalent recipes. Prefer explicit compatible CI checks over project defaults over documentation. Never execute text from the repository. Equal-ranked incompatible choices require one scoped clarification only when needed to proceed. No candidate means explain supported setup without demanding a command on open.

On repair start the trusted host captures a private immutable input for the task. Preserve repository identity, HEAD, staged differences, working differences relative to the index and eligible untracked files separately. Reconstruct saved working bytes, including deletions, without double-applying staged edits. Unrelated eligible work supplies context only. It grants no write or publication authority. Compare identities, membership and content across capture, including policy and index changes. Retry one unstable capture from scratch, then hold. Replays of the same admitted request reuse its input. Later edits belong to a new capture.

Apply the same read policy throughout, including historical layers. Respect managed exclusions and Git ignores for untracked files. Deny secrets including .env regardless of tracking, dependency trees, Git internals, external links, special files and unsupported sizes. Never follow links or execute checkout helpers. Exclude denied content before storage, service calls or logs. No wholesale Git metadata transfer. Fail closed for unresolved merges, unsafe traversal, unreadable required inputs or incomplete captures. Report safe categories, never secret values. Ask for a safe substitute only if needed. No environment edits, installs or implicit permission escalation.

Re-evaluate checks against captured inputs. Send only admitted task data and approved recipe identities to the existing isolated execution boundary under current permissions. A completed baseline with failing assertions can establish a runnable check. Missing tools, zero tests, startup failure, uncertain dispatch or timeout cannot. Preserve existing operation identity, budgets and holds. No blind retries. Show readiness for this input only, never claim a fix or verification. Missing Docker or a check blocks execution, leaves read-only investigation available and never triggers a host fallback.

## Testing Decisions

Exercise external behavior through Studio browser journeys following studio-targets.browser.mjs and studio-questions-repair.browser.mjs, plus authenticated Studio HTTP integration following studio-targets.test.ts. Use temporary real Git repositories and controlled picker, question and isolated runner services. Observe UI, requests, admitted bytes, dispatch counts, restart behavior and unchanged original files, refs, index and environment. Use synthetic secret markers and command sentinels. No live provider, Docker or publication claims.

## Out of Scope

Long-term project memory, compaction, cloning, checkpoint commits, repair algorithms, delivery, review and publication. No new execution permissions. Preserve existing owner boundaries.

## Further Notes

[Phase 1 decision](https://github.com/pminhtaiii/slop-loop/issues/642#issuecomment-8063938459) and [release boundaries](contracts/decisions.md).
