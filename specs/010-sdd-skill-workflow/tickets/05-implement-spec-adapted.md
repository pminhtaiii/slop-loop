# 05: /implement-spec adapted to the repository

**What to build:** `/implement-spec` is vendored from upstream commit `3e16bfae` and adapted so a coordinator can build a ticket-based feature end to end:
- the feature branch is the integration branch;
- the frontier comes from ticket 03's validator;
- each ticket gets one fresh implementer in a worktree reserved through the workspace guide, using `tdd`, which merges the integration tip before handoff;
- each accepted ticket goes through the merger contract, and its Status changes to `done`;
- `code-review` runs once all tickets are done, with one fresh implementer fixing its findings;
- publication uses `pr-workflow.mjs publish --mode push-only`, followed by paired-ticket completion and the context refresh.

The agent-context helpers accept a ticket file as a task source. `build-spec` is labelled legacy, for features 001–009.

**Blocked by:** 02, 03

**Status:** done

- [x] `implement-spec` vendored with upstream metadata and the adaptations above, identical in both trees
- [x] The agent-context helpers take a ticket file as the assignment source, with tests, and existing `tasks.md` assignments keep working
- [x] A dry run on ticket 02's sample feature computes the frontier and produces correct worker and merger briefs
- [x] `build-spec` carries a legacy note pointing new features to `/implement-spec`
