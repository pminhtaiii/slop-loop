# 03: Enforce behavior-based naming

**What to build:** Make pnpm run lint reject new numbered repository paths without renaming all legacy files.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Source: specs/012-architecture-deepening/spec.md, story 3 and Testing Decisions. Planning only; specs/012-architecture-deepening/contracts/decisions.md governs release.

- [ ] Using existing ESLint and no new dependency, fail with path diagnostics for mixed-case uc0N anywhere in files or folders, including non-TS files, and trailing -v0N file stems (N is one digit). Accept behavior names.
- [ ] Allow the suffix only in versioned vNN contract folders; reject uc0N there too. Test Windows and slash-separated paths and files moved to a new forbidden path.
- [ ] Baseline existing exceptions once. Compare normalized paths with the base: unchanged legacy paths and removals pass; additions, swaps and stale entries fail. Retire exceptions on migration without changing exports or wire identities.
