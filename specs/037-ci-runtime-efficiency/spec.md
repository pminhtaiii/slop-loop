# Faster PR feedback without losing runtime coverage

## Problem Statement

Contributors wait for a full runtime run even when only prose changed. A fast green result is useful only if reviewers can tell what actually ran. Cutting unit tests by count targets the wrong cost. In the #747 JUnit report, integration cases accounted for roughly 70% of summed case duration and unit cases about 9%. Case durations overlap and some files under unit launch browsers.

## Solution

Keep Studio journeys and component safeguards. Show why each PR receives a full or reduced runtime run, distribute full runs across three Ubuntu runners and measure both elapsed time and runner usage. Aim for a median of five minutes to actionable PR results. Report a miss honestly and keep coverage intact.

## User Stories

1. As a contributor, I want to see queue, build, test and end-to-end feedback times so I can tell what delayed my PR.
2. As a documentation author, I want a narrowly scoped check for prose-only edits so I can iterate quickly.
3. As a maintainer, I want ambiguous changes and main pushes to run every runtime file so selection mistakes cannot silently hide regressions.
4. As a developer, I want three workers to share the full workload so slow suites finish sooner.
5. As a reviewer, I want one stable runtime result with per-worker diagnostics so partial work cannot look complete.
6. As an integration test owner, I want to identify repeated expensive setup and verify that isolation survives its removal.
7. As a component owner, I want fewer redundant cases while retaining distinct failures, boundaries and recovery behavior.
8. As a Studio owner, I want browser journeys and protected approvals to remain independent of runtime selection.
9. As a CI maintainer, I want consistent setup across workers without losing provenance or the fresh dependency policy check.
10. As a release owner, I want a measured rollout and a tested fallback so slower or incomplete checks can be reversed.

## Implementation Decisions

- Measure from the PR synchronization event (earliest workflow creation for that head as a labelled proxy when unavailable) to the last relevant terminal result. Include queues, the four ci-v5 checks, three push-only regression checks and all applicable Studio workflows, including E2E. Group by repository, PR, head and event. Distinguish attempts, cancellations and unrelated metadata edits. Display first failure separately. A skipped journey never counts as a pass.
- Only a nonempty, complete PR diff consisting solely of regular modified Markdown files under docs/ or specs/ qualifies for the reduced route. Use the event base and head, unique merge base and NUL-safe paths. Exclude generated contracts, executable inputs, fixtures and files consumed by tests or build tools. Start with an explicit base-owned allowlist of proven inert documents. Require an unchanged file type and mode and a reviewed consumer inventory. Unknown, mixed, added, moved, deleted or unprovable inputs, changes to policy, dependencies, scripts or tests, and all other events select full. If a verified candidate cannot be established, fail the check.
- Keep lint, types, repository policy, metadata, contributor tests, build and the native SQLite check. Reduced runtime runs still verify build identity and the complete source/emitted mapping. Run the emitted bootstrap test as the minimum smoke set after validating the full runtime inventory, report selected and omitted files, and publish the reason. No skipped job may stand in for runtime success. On main pushes, manual runs, local defaults and rollback run the complete suite. Never reuse a reduced report for full acceptance.
- In full mode partition the verified sorted file inventory into three disjoint lists. Assign longest estimated files first to the lightest total, breaking ties by path then worker index. Use a reviewed versioned duration table from successful full reports. Give unknown files the median positive weight, or equal weights for all if the table is missing or invalid. Timing data may affect ordering only. Empty partitions require an explicit empty assignment and receipt. Empty full inventories fail.
- Build once. Every worker validates the same repository, head, base and merge when available, run, attempt, OS and build manifest before executing its list. Use distinct report names. After activation the existing runtime-tests result must run even after upstream failure and require successful jobs plus a matching execution receipt for every expected partition. Independently recompute assignments and compare actual launched file lists, terminal outcomes and parseable JUnit reports. Account for individual skips and fail on unexplained omissions, extra files, duplicate execution, mismatched mode or stale evidence. Partial reruns lacking a same-attempt build require a full rerun. Preserve existing artifact retention, failure diagnostics and read-only privileges.
- Keep the four direct ci-v5 identities and the three additional push-only checks. The runtime result covers only runtime work. The current workflow contracts explicitly reject shards and assume a complete single job. Before activation obtain a separate scoped contract amendment, update the active shape assertions and consumers together, and preserve historical policies. Do not change live protection. Selection and parallel execution can each be demonstrated with the other disabled. Use separate switches defaulting to full single-runner execution during rollout.
- Keep Studio relevance, core, integration, additional, skip accounting, independent assurance and human sign-off untouched. Treat browser journeys as protected regardless of directory. Preserve frozen installs, fresh metadata checks, candidate verification, platform checks and permissions during setup reuse. Avoid caching built outputs or sharing mutable test state.

## Testing Decisions

Use the GitHub Actions PR and push results, job summaries, artifacts and exact-head completion checks as the acceptance surface. Use existing workflow-contract, partition, artifact-identity and publication-policy fixtures for controlled failures that would otherwise require breaking a live PR. Assert observable sets, exit status and evidence. Synthetic runs cannot prove hosted performance or actual browser behavior.

Before activation, qualify with an owner-approved, opt-in shadow run on real PR events. Keep full single-runner verification with existing file concurrency authoritative. Give experimental jobs unique non-gating names and artifacts. Run both routes on the same head with the same runner class and build inputs. For each route construct its timeline using shared checks once plus its own runtime jobs only. Exclude the other route's exclusive work from projected duration and cost. Also report total actual pilot usage including both routes. A shadow result cannot approve a PR or enable a switch.

Enroll consecutive heads within each cohort (eligible prose and full changes), using the reviewed classifier for both sides. Compare at least five distinct paired successful heads in each cohort, retaining every failed or cancelled enrollment in the denominator. Count one original event per head, including all its attempts. For each route within each cohort divide total runner-minutes, heads with any retry and heads with any failed or timed-out attempt respectively by all enrolled heads. Report cancellations separately. An incomplete pair, missing timing or cancellation without a conclusive rerun blocks qualification. Publish sample IDs, counts, median and nearest-rank p95, runner-minutes summed across jobs, retry and failure rates, and excluded or missing samples. For latency use the first complete successful result including prior retries. Include failed and cancelled work in cost and reliability reporting. The five-minute target applies separately to both PR cohorts. Missing data means insufficient evidence. Distinguish CI wall time from the runner's own elapsed time.

## Out of Scope

No automatic merge, provider runs, new credentials, branch protection edits, blanket unit-test quotas or E2E modifications. No reduced runtime selection for code changes in this first release. No change to approval, repair or product behavior.

## Further Notes

The [decision record](contracts/decisions.md) governs release. At baseline 04126bbd, #748 already used all available CPUs in one job. Its runtime command took 566 seconds versus 585 on #747 and 658 on the prior main push, with 538 files, 7,244 passes and 24 skips each. These observations motivate measurement and do not establish a stable effect.
