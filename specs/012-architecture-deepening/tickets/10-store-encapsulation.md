# 10: Enforce state-store encapsulation

**What to build:** Close the temporary migration surface once approval, task/checkpoint, journal and owner callers no longer require private imports.

**Blocked by:** 06, 07, 08, 09

**Status:** pending-dependencies

Source: specs/012-architecture-deepening/spec.md, story 10 and Testing Decisions. Planning only; specs/012-architecture-deepening/contracts/decisions.md governs release.

- [ ] Remove obsolete entry points after confirming zero consumers across the four migrations. Public operations, approved test seed access and file-backed parity remain green.
- [ ] Use no-restricted-imports in pnpm run lint: outside src/persistence/adapters, forbidden relative and aliased deep imports and re-exports fail with diagnostics, while public port imports and adapter-internal references pass.
- [ ] Run repository lint without migration exceptions; verify runtime cannot import test-only seeding and the approved public facade remains usable.
