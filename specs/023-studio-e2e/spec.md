# Studio end-to-end run

## Problem Statement

Studio has individual Chrome scripts and runtime tests. Contributors lack one reproducible command, coverage across critical user journeys and shared enforcement independent of a particular agent.

## Solution

Exercise Studio through real Chrome against isolated, controlled projects. Reuse verified browser scripts where they already prove the outcome. Run the expensive checks on GitHub. Keep a cheap local route to one journey.

## User Stories

1. As a developer I want to paste one issue link and inspect the cited answer for my checkout.
2. As an operator I want errors, unauthorized access and ambiguous requests to stop safely or request one missing fact.
3. As a maintainer I want proof that repair, human decisions, recovery and review cannot falsely report success.
4. As a contributor using any agent I want changes to protected tests to require approval and relevant changes to run the suite before completion.

## Implementation Decisions

Use Playwright and the existing Studio HTTP server with per-case temporary state, generated operator credentials or existing isolated fixture credentials, ephemeral ports, the seeded store and deterministic dependencies. Separate core browser flows from integration runs that exercise multiple components or real isolated local processes. Pin browser tooling. No billed model requests, production credentials, real issue writes or unattended live approvals. Keep existing tests unchanged. Prefer accessible labels and roles in new drivers.

Approved journey inventory, with stable IDs for the coverage map

- E01 authenticate and access workspace, E02 deny missing or invalid credentials, E03 isolate operator changes, E04 constrain targets and workspace access.
- E05 import registered issue and comments, E06 route question, E07 route defect, E08 resolve from comments, E09 investigate and clarify once, E10 refuse withdrawn, unsupported and conflicting requests, E11 inaccessible, malformed and stale reports.
- E12 grounded repository answer, E13 open and match excerpts, E14 follow-up context, E15 insufficient evidence, E16 cancellation and provider failure.
- E17 manual report and reproduction, E18 plan approval and resume, E19 inspect patch, E20 verification and reviewed delivery, E21 rejection, E22 failed verification and bounded replan, E23 attempts exhausted, E24 duplicate submission, E25 invalidate changed evidence.
- E26 recover on refresh, E27 stream reconnect, E28 reopen pending approval, E29 stale, replayed or mismatched decision, E30 interrupted execution without duplicate effects.
- E31 reviewer acceptance, E32 reviewer rejection, E33 withheld completion on missing evidence, E34 budget and deadline refusal, E35 untrusted instructions never authorize execution.

## Testing Decisions

Seed a fresh workspace for each test, use observable UI assertions and verify forbidden effects at controlled boundaries. Run one new path to green before expanding. Distinguish browser coverage of user-visible states from backend integration checks of internal retries, recovery and reviewer behavior. Link coverage IDs to executable evidence and identify any unsupported paths. Preserve existing assertions. Do not equate a simulated response with live acceptance.

Use a repository-wide policy in AGENTS.md and fast local guards, with CI verifying protected changes against trusted base and approval evidence independent of the author. Run relevant CI on the actual PR candidate even for new or edited tests. Test denied edits, additions, deletion and renaming, changed application files, failures and stale evidence. Jobs need bounded time, clean isolation, explicit status and no secret-bearing artifacts. Local Git hooks cannot intercept arbitrary editor writes. Document pre-edit permission and enforce at the earliest shared boundary.

## Out of Scope

Studio UX E36–E40, E41–E44, other clients' private hooks, live acceptance, deployment and changing remote branch protection.

## Further Notes

Pilot issue cases live in scripts/pilot/cases.json. Keep the frozen evaluation datasets outside this effort.
