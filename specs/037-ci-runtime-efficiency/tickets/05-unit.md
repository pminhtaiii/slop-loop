# 05: Consolidate redundant component tests with coverage evidence

**What to build:** Keep focused component guarantees while removing demonstrated duplicate work. Covers stories 7 and 8. See specs/037-ci-runtime-efficiency/spec.md and contracts/decisions.md for the verification and release boundaries.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Inventory cases by behavior and input partition in the ten unit files with highest summed case time in a pinned full report. Identify browser and integration behavior regardless of directory and exclude it from edits.
- [ ] For each proposed consolidation, map old inputs, assertions, edge cases and failure messages to retained checks. Preserve distinct permissions, errors, boundaries and recovery cases. Compare an introduced fault for each behavior before and after using isolated fixtures.
- [ ] Report before and after case counts, elapsed times and existing coverage evidence. Retain reductions only if the same faults are detected and no covered behavior is lost. If no duplicate qualifies, deliver the reviewed map with reasons and remove nothing.
