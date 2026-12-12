# 07: Migrate state-store consumers

**What to build:** Move remaining task and checkpoint consumers and fixtures to 05's port and test seed entry. Approval writes, lifecycle and ownership migrate separately in 06, 08 and 09.

**Blocked by:** 05

**Status:** pending-dependencies

Source: specs/012-architecture-deepening/spec.md, story 7 and Testing Decisions. Planning only; specs/012-architecture-deepening/contracts/decisions.md governs release.

- [ ] Compare public task creation, checkpoint read and resume with pre-migration results; unknown tasks and corrupt checkpoints preserve missing/refusal behavior without creating replacement authority.
- [ ] Exercise interrupted resume after file reopen and stale checkpoint updates. Verify no duplicate effects or overwritten newer state. Keep parity and restart tests green per migrated caller group.
- [ ] Inventory remaining imports and file access: no direct task or checkpoint paths, private store construction or raw record fixtures outside adapters for these callers. Keep test seeding unavailable to runtime.
