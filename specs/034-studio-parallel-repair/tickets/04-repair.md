# 04: Recover from conflicting edits and failing combinations

**What to build:** Recover a failed combined candidate from 03 while retaining the verified tip and authorized work.

**Blocked by:** 03

**Status:** pending-dependencies

Part of #647 under #641. See specs/034-studio-parallel-repair/spec.md stories 5–6 and contracts/decisions.md. Planning only until released. Add independent Unified Chat browser and authenticated Studio HTTP coverage with temporary real Git repositories and controlled provider and runner responses.

- [ ] Exercise a same-hunk conflict and disjoint passing submissions that fail together. Preserve both submissions, prior verified state and specific failure evidence. Keep independent work eligible. Have the orchestrator assign a coder correction, then verify the repaired combination.
- [ ] Discover a dependency mid-run. Pause affected assignments, validate a complete execution-only revision and reject late superseded writes. Preserve compatible progress and recheck rebuilt downstream work without new fix approval.
- [ ] Change the diagnosis or approved files. Demonstrate fresh approval before edits, rejection waiting for direction, three material replans maximum and incomplete outcome on further demand or exhausted repair limits. No silent scope expansion or merger-authored implementation.
