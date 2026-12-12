# 09: Encapsulate workspace ownership

**What to build:** Use 05's task serialization for initial owner publication, chain resolution and recovered successor installation.

**Blocked by:** 05

**Status:** pending-dependencies

Source: specs/012-architecture-deepening/spec.md, story 9 and Testing Decisions. Planning only; specs/012-architecture-deepening/contracts/decisions.md governs release.

- [ ] Through task-keyed owner operations, publish and reopen a valid chain. Preserve missing-owner behavior. Reject stale executor, broken links and cycles without mutation or unbounded traversal.
- [ ] Race two successors against one predecessor: only one becomes current, the loser cannot overwrite it, and a file-backed reread agrees. A failed write leaves prior ownership intact and permits retry.
- [ ] Runtime supplies task identity and expected executor, never paths or locks. Preserve existing authority checks and serialized publication without nested lock acquisition.
