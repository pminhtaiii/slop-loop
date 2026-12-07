# 03: merge-pair command

**What to build:** a command merges an authorized PR pair end to end:
- it requires a flag naming the authorized public PR number;
- it brings the feature branch up to date with `development` when it is behind, and republishes;
- it marks both PRs ready;
- it waits for the required checks on the final head, including checks restarted by the ready transition;
- it reads `pr-workflow.mjs status` and its `reviewPolicy`: it proceeds on `MERGE_AFTER_FIXES` or `MERGE_WITHOUT_REVIEW` and stops with the reason otherwise;
- it merges the public PR pinned to its full head SHA, then the mirror, and reports both merge commits.

**Blocked by:** None (can start immediately). It depends on the advisory `reviewPolicy` from the separate review-policy PR. Integrate after that PR merges.

**Status:** ready-for-agent

- [ ] Without the authorization flag, or with a mismatched PR number, it refuses before any remote action
- [ ] A failed required check, or a `SECOND_REVIEW` or `WAIT_FOR_REVIEW` decision, stops with a named reason
- [ ] The public PR merges before the mirror, both pinned to their reviewed heads; mirror CI failure caused by account billing is reported, not treated as a blocker
- [ ] Tests use a fake `gh` and git layer, with no network
