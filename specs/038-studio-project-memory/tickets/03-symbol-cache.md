# 03: Navigate current Python symbols and reclaim cache space

**What to build:** Answer a cross-file question using guarded definitions and references even with guide learning absent. Expose disposable cache controls in Studio.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Source: `specs/038-studio-project-memory/spec.md`, stories 5, 6. Verify through Studio browser and runtime host under Testing Decisions. See `contracts/decisions.md` in the same feature. Planning only, separate implementation authorization required.

- [ ] Follow a permitted imported definition across folders and cite current spans. Populate only from inspected inputs. Ambiguity, partial coverage, parse errors, unsupported versions and cache failure fall back to guarded discovery or abstention.
- [ ] Change a dependency without committing, revoke access and switch branches. Reject stale hits and denied metadata including indirect edges, and demonstrate isolation across operators and workspaces.
- [ ] Show separate byte counts for cache and durable data (zero when absent), set the allowance, clear one cache and verify cold rediscovery. Zero or disabled caching leaves no new entries.
- [ ] Exercise competing writers and in-flight clear, deterministic least-recently-used eviction, failed reservation and restart. Stay within the allowance including staged writes. Preserve seeded durable, recovery and approval records byte for byte.
