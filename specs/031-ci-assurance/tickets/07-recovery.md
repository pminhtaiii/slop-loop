# 07: Restore an approved issue repair from a durable checkpoint

**What to build:** Let the same operator reopen and explicitly continue the production issue repair after backend replacement at the post-application checkpoint.

**Blocked by:** None (can start immediately)

**Status:** in-progress

Cover stories 6 and 9 in ../spec.md under ../contracts/decisions.md. Exercise the production HTTP and owner storage boundaries in separate processes. The independent Chrome proof remains in ticket 04.

- [ ] Persist a versioned checkpoint outside the task workspace after confirmed application and before delivery. Join the authenticated operator, issue and revision, task, run, experiment, workspace, diff, approval versions and recorded effects to durable owner evidence. Do not store credentials or trust client-supplied bindings.
- [ ] Kill the backend at the checkpoint and reopen with the same store. Recover the same history and pending state without dispatch. Reject stale actions, foreign operators, changed workspaces, missing or corrupt records and uncertain effects with zero new side effects. Preserve earlier stores without assuming recoverability.
- [ ] Require fresh owner authorization for explicit continuation. Race two requests and prove only one advances. Verify one application, one start, unchanged prior charges, fresh verification and review, exactly one delivery and consistent receipts after a second restart. Run bounded automated coverage with deterministic external transports only.
