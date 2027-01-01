# 07: Qualify combined CI modes and rehearse rollback

**What to build:** Give release owners a single evidence report for the integrated selection, parallelism, test changes and shared setup. Covers stories 1–10. Requires all six outputs, including negative optimization results. See specs/037-ci-runtime-efficiency/spec.md and contracts/decisions.md for the verification and release boundaries.

**Blocked by:** 01, 02, 03, 04, 05, 06

**Status:** pending-dependencies

- [ ] Use the owner-approved shadow protocol in Testing Decisions before activation. Compare the same candidate in full single-runner and three-runner modes, with selection enabled and disabled. Reduced runs use one runner. Verify each full reference, approved consolidation map, exact smoke subset and unchanged Studio relevance. Distinguish documented skips from lost tests.
- [ ] Exercise a relevant Studio PR and a prose PR, a main push and a manual full run. Report exact-head core and integration outcomes and all relevant journeys. Missing required results or coverage differences block rollout. Use controlled fixtures for failure paths and retained hosted results for actual timing.
- [ ] Publish both cohorts and uncertainty using Testing Decisions. Report whether each median meets five minutes and show p95, cost and reliability changes. Hold activation for insufficient evidence, worse median, increased retry or failure rate, higher mean runner-minutes per head in either cohort or a target miss pending owner review.
- [ ] Force a missing shard and a bad routing input independently. Show the expected failure or full fallback, then disable both switches and verify a complete single-runner rerun with the original check names and no stale evidence. Record the owner decision separately. Do not enable or merge automatically.
