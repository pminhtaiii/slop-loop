# Studio project memory

## Problem Statement

A developer asks where payments are validated. In another product session they ask about refunds. Studio can repeat the same searches, or worse, follow yesterday's path after a local edit. A guide that lists every module in every prompt also makes small questions expensive. Developers need to see what Studio remembers and correct it without editing their project.

## Solution

Give each selected local Python project a small, inspectable navigation guide. Learn from permitted investigations as they happen. Route from a structural overview to topics and current source, even when a concept spans folders. The existing orchestrator assembles each invocation and maintains the guide. No additional agent, background crawl or setup step is required.

Example: a saved Payments topic points to a policy symbol and related tests. A refund question can follow that route. If the policy moved in the working tree, Studio drops the obsolete route, searches normally and cites the new evidence. A reviewer gets independently verifiable pointers, never the coder's verdict.

## User Stories

1. As a developer, I want to open a project immediately and save scoped navigation pointers across product sessions without checkout writes.
2. As a maintainer, I want to inspect provenance, correct, preserve, delete or disable memories and see those choices survive restart.
3. As a returning developer, I want Studio to learn reusable routes from supported answers without retaining transient work.
4. As a branch-switching developer, I want moved, modified or disallowed sources checked before any remembered pointer influences an answer.
5. As a developer, I want current symbol and reference navigation even if indexing is partial or unavailable.
6. As an operator, I want to see and reclaim cache space without losing durable knowledge or recovery evidence.
7. As a developer with many modules, I want a compact start and task-specific expansion across related folders.
8. As a reviewer, I want permitted navigation help without inheriting another role's conclusions, session history or authority.
9. As a maintainer, I want reproducible comparisons of discovery effort, answer support, maintenance cost and failure behavior.
10. As an evaluator, I want a separate reproducible live-model protocol with explicit release conditions.

## Implementation Decisions

### Scope and ownership

Follow Wayfinder #641, the opening decision #642 and discovery question #649. Extend Studio's local project profile and question path. Keep the accepted UC-02 corpus, judging inputs, retrieval contract and approval and recovery boundaries intact. Reuse guarded search and current reads under ADR 0008. No GitHub, Docker, model call, repository execution, setup scan or checkout write is required on open.

- Project memory is an advisory cross-session navigation guide. Bind storage outside the checkout to the authenticated local operator, persistent project identity and canonical workspace. Recheck resolved root and current access on every operation. A replacement, moved or ambiguous root requires explicit re-selection and starts isolated. Never use remote URL, branch or basename alone as identity.
- Expose authenticated project-scoped list, create, revise, preserve/unpreserve, delete, disable/enable and clear actions in Studio. Return current revision, topic, relative target, origin, last verification and validity for eligible entries only. Deny unauthorized requests without revealing existence. Validate paths, size and schema at ingress. Reuse existing host request limits. Reject empty labels, malformed records and out-of-root links. Show a safe conflict on stale revisions and require reload. Confirm destructive clears and show write failures without claiming success.
- Use atomic, revision-checked local persistence. Advance a generation on clear, disable and deletion so late observations cannot restore entries. Serialize by project, merge unrelated edits on latest state, and reject stale conflicting writes. Remember suppression by normalized topic and target after deletion until explicit recreation or clear. Clear erases guide and suppression data and switches learning off. Disable retains data but prevents automated reads, learning and cache use. Allow management while disabled. A corrupt or unavailable store falls back to ordinary discovery with an advisory, without overwriting user data. Never let a partial commit become visible.

### Learning and freshness

- Store a normalized topic, relative location, optional qualified symbol, relationship or convention, origin, supporting relative spans with content fingerprints, revision, preservation flag and validation state. Keep source text, secrets, raw prompts, command output, answers and reviewer judgments out. Labels and descriptions are untrusted data. Never promote them into instructions, permissions, skill choices or executable commands.
- After a supported read-only answer, derive candidates from cited eligible locations and observed relationships. Accept a direct route on first verified use. Require matching independent observations in two product sessions before promoting a broader convention. Keep only a pending fingerprint and evidence references until confirmed. Discard failed, interrupted, speculative or unsupported discoveries. Use local post-answer maintenance without another inference call. Losing a pending update is safe.
- Upsert by normalized topic, relation and target. A verified repeat refreshes metadata, a lookup alone does not. Consolidate duplicate pointers, retain one entry per relationship, discard obsolete automatic routes and pending records when invalidated. Never override a human correction or silently remove a preserved entry. Flag a stale human entry without injecting it. Inactivity alone does not erase valid knowledge.
- Before display or reuse, enforce current exclusions and guarded resolution including ignored, secret, symlink and traversal boundaries. Suppress all denied metadata including labels, logs and counts derived from forbidden targets. Check all supporting sources against the current eligible working view including uncommitted changes, deletions and eligible new files. Branch or revision drift forces revalidation. A matching HEAD alone proves nothing. Hold unavailable hints, retire invalid automatic links, search afresh and verify a consistent current view before citing. If drift persists, report insufficient evidence. Apply role-specific captured inputs for isolated tasks. Memory never establishes evidence or authority.

### Structural navigation and storage

Build a disposable local index progressively from permitted Python files already inspected. Use syntax-derived qualified definitions, imports and resolvable references with file digests, scope and parser version. Treat ambiguous edges as candidates. Reuse compatible existing retrieval where available. Never import project modules or assume a complete call graph. Validate hits against the current source, invalidate changed dependencies and fall back to guarded search on misses, partial coverage, unsupported syntax, stale versions or errors.

Show guide and cache bytes separately in project settings. Offer per-project cache clearing and an operator-wide configurable cache allowance (proposed default 256 MiB, zero disables caching). Account for committed and staged bytes before admission. Evict least recently used disposable project entries first with deterministic identity tie breaks. Skip caching when space cannot be reserved. Clear cancels pending cache writes. Keep durable entries, instructions, session records, approvals, checkpoints and artifacts outside eviction. Expose durable growth for inspection. This allowance does not govern prompts.

### Context assembly

The orchestrator selects context per call within existing policy and model limits. Keep applicable trusted instructions, current request, permitted capability descriptions, relevant same-session history, optional project hints, structural results and scoped artifact handles distinguishable. Load skill details and large outputs only on permitted demand. Never copy whole transcripts between roles. A summary cannot authorize work. Preserve independent reviewer evidence collection. Exclude proposals from isolated repair and review from the shared guide.

Start with project identity and a compact overview of observed roots and conventions. Keep module lists below topic routes. Expand only matching topic paths or explicit follow-ups, deduplicate shared targets, and ask for clarification or use ordinary search on ambiguous matches. Prefer explicit topic/symbol matches over related hints. Drop optional expansions before required context when space is tight. No new fixed memory token cap. Adding unrelated sibling modules must leave initial memory content unchanged for the same overview and request.

## Testing Decisions

Use new Studio browser journeys alongside `tests/runtime/integration/studio-questions-repair.browser.mjs` and runtime host integration scenarios following `tests/runtime/integration/question-host.test.ts`. Check rendered controls and supported answers across product sessions, then observe provider inputs, tool activity, persisted outcomes and current citations using isolated temporary projects and controlled providers. Exercise restarts, concurrency, denied paths, timeouts and failures. Preserve existing protected tests and frozen evaluation material. Assertions target external behavior, never private helper layout.

Compare identical questions and source states with memory disabled and enabled, including maintenance costs. See the [evaluation plan](evaluation.md) for controlled acceptance and the separate live-model protocol. Controlled results cannot establish real-model quality.

## Out of Scope

A new autonomous agent, unrestricted background scans, whole-repository graph ingestion, automatic instruction edits, cloud sync, additional execution or publication rights, replacement conversation compaction, checkpoint changes, new language support and actual live evaluation.

## Further Notes

The [decision record](contracts/decisions.md) governs release. The numbered tickets are the implementation plan. Roots 01 and 03 can progress independently after authorization. Ticket 02 depends on 01, ticket 04 needs 02 and 03, and 05 and 06 independently exercise 04.
