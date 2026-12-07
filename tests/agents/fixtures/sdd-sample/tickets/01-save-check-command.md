# 01: Save a named check command

**What to build:** A contributor can save a named command in a caller-selected local store and replace it by saving the same name again. Covers spec story 1.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] A saved command survives restarting the CLI.
- [ ] Saving the same name replaces its command without duplicating the entry.
- [ ] Blank names or commands fail without changing existing data.

Read [the spec](../spec.md) for the store contract and agreed CLI test seam. Verify with isolated temporary stores through the contributor CLI; leave saved commands unexecuted.
