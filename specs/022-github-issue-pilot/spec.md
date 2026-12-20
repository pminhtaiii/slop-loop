# From a GitHub issue to a cited answer or verified repair

## Problem Statement

A Studio operator currently moves reports between workflows by hand. An ambiguous issue can stall without explaining which fact is missing. A visible patch alone cannot tell the operator whether a repair passed verification.

## Solution

Paste one issue link for a prepared Python store. Show what Studio read, which revision it examined, why triage selected a route and what remains uncertain. Return citations for questions. For an admitted repair show reproduction, approvals, checks and review through the final outcome. Keep manual workflows available.

## User Stories

1. As a maintainer I want a small resettable store and known cases so I can replay failures cheaply.
2. As an operator I want clear questions distinguished from repair requests without a routing prompt or unintended changes.
3. As a reviewer I want to locate the last proven repair milestone when a run stops.
4. As an operator I want one issue link to bind the report and comments to the correct project revision.
5. As a developer I want a cited answer about that revision without paying for unnecessary investigation.
6. As a reporter I want partial findings and a focused clarification only when facts are missing, with progress preserved.
7. As an operator I want a permitted fix carried through the existing approval, verification and review workflow without retyping.
8. As a maintainer I want measured cost, routing and independent replay evidence before trying a larger repository.

## Implementation Decisions

Use a disabled-by-default Studio pilot on one operator-registered GitHub repository. Configure its immutable commit, approved local source, matching host target and check set outside chat. Match the GitHub repository identity and measured content to this registration. Stage a fresh isolated repair copy only on an admitted start. A link never grants execution rights. Respect the [authorization record](contracts/decisions.md).

Keep narrow interfaces. A shared decision module evaluates fixed questions with Gemini Decision 2 through an injected adapter, validates scores and accounts for one bounded request. UC-01 owns intent policy and evidence. Studio owns dispatch. The existing IssueAssessor owns bounded investigation. Avoid a second investigation abstraction. Keep existing manual routes and Auto behavior intact. Apply ADRs 0005 and 0008. Lightweight routing is a distinct recommendation and must never fabricate a full assessment, severity or authority.

Treat issue text, comments and snippets as untrusted evidence. Only the registered operator and project may access a run. Require existing exact-text disclosure checks before model calls. Keep credentials server-side and outside target workspaces. Enforce host deadlines, byte and call limits throughout. Keep redacted stage, reason, evidence references and cost counters without raw prompts or secrets. Missing permission or unavailable dependencies produce a visible blocked state.

Bind one operation to operator, repository, commit, issue ID, report and comment digest, configuration and submission key. Before dispatch or resume recheck binding and current report revision. Reject stale or foreign state, conflicting retries and concurrent duplicate starts. Replay identical submissions against their existing receipt. Reconcile unknown outcomes with owner state before retry. Preserve the same task for clarification. Expose a manual recovery path after lost host state without inferring completion or resuming from tab history.

## Testing Decisions

Exercise the Studio browser journey and its HTTP/activity stream with controlled GitHub MCP, model and owner responses, following the Studio Auto, triage browser and repair outcome suites. Observe requests at the external adapters, visible outcomes and forbidden side effects. Replay refusals, interrupted requests, changed revisions and duplicate submissions. Pin deterministic cases and keep expected routes, citations and hidden checks outside model-visible files. Existing UC-02 benchmark and grading remain frozen.

Separately authorize actual GitHub, model, Docker and reviewer runs. Record revision, model configuration, limits, attempts and sanitized evidence per case. A controlled pass establishes orchestration only. A real pass establishes the exercised cases only.

## Out of Scope

Arbitrary repository execution, SQL infrastructure, automatic GitHub writes from Studio, PRs for target fixes, unattended approvals, backend restart recovery, broader language support and changes to evaluation gold data.

## Further Notes

The Wayfinder map tracks decisions. Ticket status tracks implementation. Record any missing prior-run evidence as unknown. Do not assume a diagnosis from a screenshot or UI badge.
