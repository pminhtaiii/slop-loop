# 04: Adapted planning gate

**What to build:** the planning workflow documents describe the new pipeline: `/to-spec`, then `/to-tickets`, then the validator, then two independent review lanes, then the plan-approved gate. The lanes' rules cover:
- every user story is covered by at least one ticket;
- ticket acceptance criteria are testable;
- the blocking edges gate only genuine dependencies;
- slices are vertical.

The P0/P1/P2 severity table stays. Spec Kit planning skills are labelled legacy, for features 001–009 only.

**Blocked by:** 03

**Status:** pending-dependencies

- [ ] The planning workflow and planning-review documents describe the new pipeline and its artifact table, with the `tasks.md` path kept for legacy features
- [ ] The review-lane briefs or templates check the spec and ticket rules above
- [ ] `speckit-specify`, `speckit-plan` and `speckit-tasks` carry a legacy note pointing new work to the new skills, in both trees
- [ ] Context consistency checks pass after the edits
