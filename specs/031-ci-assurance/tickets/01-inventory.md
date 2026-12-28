# 01: Account for browser coverage on every relevant PR

**What to build:** Give contributors a CI summary that exposes missing tests and tells agents when to wait.

**Blocked by:** None (can start immediately)

**Status:** in-progress

Cover stories 1 and 2 in ../spec.md under ../contracts/decisions.md. Verify through the PR check summary and agent completion decision.

- [ ] Enumerate tracked browser scripts independently of the runner. Classify each exactly once as required, conditional with an explicit trigger, or excluded with reason and owner. Include thread journeys and Studio intake. Fail on unknown, duplicate, stale or silently demoted entries. Require human review of changes to the expected inventory and applicability rules.
- [ ] Compare expected files and journeys with results for the PR head, tested merge tree and current run. Exercise removed, skipped, partial, stale, wrong-tier and duplicate reports plus a successful complete run. Surface runtime and tooling skips with their reasons and flag new unexplained skips against the base.
- [ ] Document in agent guidance and demonstrate with a fixture PR that pending or absent required jobs block completion, justified exclusions stay visible and unrelated changes retain their documented exemption. Keep broad runs on GitHub and preserve existing gates.
