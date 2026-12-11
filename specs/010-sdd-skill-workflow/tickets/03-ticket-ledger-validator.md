# 03: Ticket ledger validator

**What to build:** the planning helper validates a feature that has a `tickets/` folder:
- the spec has its required sections;
- ticket numbers are unique and contiguous;
- every "Blocked by" names an existing ticket;
- the graph is acyclic;
- each Status is one of the four allowed values;
- a ticket marked `ready-for-agent` has all its blockers `done`.

It reports the ready frontier. Features with `tasks.md` keep the existing validator unchanged.

**Blocked by:** 02

**Status:** done

- [x] The command-line interface selects the validator by feature layout and reports named errors for each failure class
- [x] It prints the ready frontier in a machine-readable form that implement-spec can consume
- [x] Tests use fixture feature folders, including ticket 02's sample, covering valid, missing, unknown-edge, cyclic, invalid-status and premature-ready cases
- [x] The existing `tasks.md` validation tests still pass unchanged
