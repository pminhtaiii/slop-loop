# 02: List saved check commands

**What to build:** A contributor can list the names and command text saved in a caller-selected local store. Covers spec story 2.

**Blocked by:** 01

**Status:** pending-dependencies

- [ ] Listing after a CLI restart shows every saved name and command text.
- [ ] An absent store produces an empty list successfully.
- [ ] Malformed stored data produces a clear failure and leaves the store unchanged.
- [ ] Listing displays commands without executing them.

Read [the spec](../spec.md) and [ticket 01](01-save-check-command.md) for the store contract and agreed CLI test seam. Verify via CLI subprocesses and isolated temporary stores after 01 is done.
