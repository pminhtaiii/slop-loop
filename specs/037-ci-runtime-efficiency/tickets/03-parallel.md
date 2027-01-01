# 03: Distribute the verified runtime inventory across three runners

**What to build:** Provide one trustworthy runtime-tests result and three diagnostic reports for a full run with selection disabled. Covers stories 3, 4 and 5. See specs/037-ci-runtime-efficiency/spec.md and contracts/decisions.md for the verification and release boundaries.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Prove deterministic, balanced assignment by the specified weight rule for skewed, tied, new, missing and corrupt timings. Test 0, 1, 2 and many files. Compare the exact disjoint union with the independently verified full inventory.
- [ ] Launch three Ubuntu jobs using one verified build, with independent reports and no early cancellation of siblings on a test failure. Compare file execution, cases and skips against the full single-runner reference on the same head.
- [ ] Fail the runtime result for worker failure, timeout, cancellation, stale attempt, wrong head, missing or duplicate receipt, malformed report or file mismatch. Retain available evidence and identify the failing worker. Prove a complete rerun recovers.
- [ ] Exercise historical check consumers and push-only completion against both shapes. Require the scoped workflow contract amendment before activation. Keep the unsharded fallback green with the switch off.
