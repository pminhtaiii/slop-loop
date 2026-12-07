# 02: Vendor /to-spec and /to-tickets in repository-file mode

**What to build:** `/to-spec` is available in both skill trees, pinned to `mattpocock/skills` commit `3e16bfae`, and writes `specs/<feature>/spec.md` instead of publishing to a tracker. It keeps the seam check with the user. `/to-tickets` is refreshed against the same upstream commit, keeps its dependency-aware readiness adaptation, and in repository-file mode writes `specs/<feature>/tickets/NN-<slug>.md` with the four statuses from the spec. A sample feature can be planned from a conversation into these files.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] `to-spec` vendored with upstream source and commit metadata, and adapted to write the spec file and link optional research, data-model and contract notes
- [ ] `to-tickets` refreshed to the upstream commit, with the local readiness adaptation and repository-file output path
- [ ] `.agents/skills` holds both skills; ticket 01's `check:skills` passes (the local `.claude/skills` is a link)
- [ ] A sample feature folder produced by following the skills is committed as a test fixture for ticket 03
