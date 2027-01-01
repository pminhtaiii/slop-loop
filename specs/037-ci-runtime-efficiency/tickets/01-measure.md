# 01: Measure time to actionable PR results

**What to build:** Give contributors a per-head timing report and a reproducible baseline for both PR cohorts. Covers stories 1 and 10. See specs/037-ci-runtime-efficiency/spec.md and contracts/decisions.md for the verification and release boundaries.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] A known overlapping job timeline yields the specified wall time, first failure, queue time and summed runner-minutes. Include build, runtime, applicable Studio and contributor results with run links.
- [ ] Replay cancelled, duplicate, stale-head, missing, timed-out and retried results. Show incomplete evidence and failed attempts separately. Do not count skips as success or mix metadata-only reruns into the original event.
- [ ] Produce the cohort statistics in Testing Decisions from recorded fixtures and a read-only hosted sample. Verify paired projections, actual cost and per-head rates with unequal sample sizes and attempts, shared jobs and a cancelled head. Label short samples and unavailable timestamps. Report missing API access without silently assigning zero.
