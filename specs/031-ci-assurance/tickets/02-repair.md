# 02: Verify a successful Studio repair against the actual workspace

**What to build:** Drive a seeded SAVE10 issue through Studio and real repair and review orchestration in CI.

**Blocked by:** None (can start immediately)

**Status:** in-progress

Cover stories 3 and 4 in ../spec.md under ../contracts/decisions.md. Verify through Chrome and independent workspace reads.

- [ ] Use an independent additive Chrome journey and a disposable, network-isolated execution target. Simulate GitHub and provider transports on loopback. Reject unexpected calls and missing isolation. Assert zero external calls and no real credentials.
- [ ] Reproduce 810 cents for two 500-cent items. Assert no application before the relevant approval, require explicit resumes, then verify 900 through independent execution. Inspect the resulting diff, unchanged protected tests and passing full configured regression suite.
- [ ] Correlate displayed delivery, actual review decision, run identity, patch digest and persisted verification receipt. A stale digest or missing check must prevent delivery. Publish sanitized evidence on the relevant PR in a separate job.
