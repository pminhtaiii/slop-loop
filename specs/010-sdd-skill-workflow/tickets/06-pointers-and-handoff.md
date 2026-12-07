# 06: Pointers and handoff docs

**What to build:** agents starting new feature work are pointed to the new flow. `AGENTS.md`, `CLAUDE.md` where it carries pointers, the workflow context, the context index and the active-task handoff doc name `/to-spec`, `/to-tickets` and `/implement-spec` for new features, and Spec Kit for 001–009. The active-feature entries are unchanged, apart from adding features 010 and 011.

**Blocked by:** 04, 05

**Status:** pending-dependencies

- [ ] The always-loaded pointer files gain one short pointer each, with no duplicated workflow text
- [ ] The workflow context and handoff doc describe ticket-file status as the ledger for new features
- [ ] `node scripts/agents/update-context.mjs` validation passes
