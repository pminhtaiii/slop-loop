# 05: Reclaim scratch space and continue a delivered task

**What to build:** Use the receipt from 03 to retire scratch safely and continue from the retained branch.

**Blocked by:** 03

**Status:** pending-dependencies

Part of #645 under #641. See ../spec.md stories 10–11 and ../contracts/decisions.md. Planning only until separately released. Verify through Studio browser and authenticated HTTP with temporary real Git repositories and controlled provider and runner responses. Add independent coverage.

- [ ] With a matching receipt and authority remove only owned clean idle scratch and eligible private refs. Reopen with branch, summary inputs, provenance and evidence intact. Preserve developer resources and journals.
- [ ] Interrupt cleanup, replace a path and retry. Protect replacements, active writers, dirty work, ambiguous ownership, pending publication and paused or failed tasks. Never automatically delete integration branches.
- [ ] Explicitly continue after restart from an unchanged delivered tip in fresh isolation. Retain earlier evidence, repeat checks and both reviews and require fresh approval before one advancement. Independent tasks receive distinct branches.
- [ ] Hold missing, checked-out, moved or unauthorized targets with visible guidance. Duplicate requests cannot start competing writers or replay delivery.
