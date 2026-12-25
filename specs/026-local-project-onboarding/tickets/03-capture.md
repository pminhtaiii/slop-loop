# 03: Prepare repair from the latest eligible working files

**What to build:** Request repair in the selected project and see whether a stable private input was captured before any execution.

**Blocked by:** 01

**Status:** pending-dependencies

Cover stories 4, 5, 7 in ../spec.md under ../contracts/decisions.md. Exercise Studio browser and authenticated HTTP with temporary Git fixtures and controlled services.

- [ ] Browser shows preparation or a safe hold without a file checklist. HTTP observes a post-open edit, staged and unstaged edits in one file, both deletion layers, unrelated work and an untracked test in the correct captured layers. Later edits and duplicate requests cannot change the admitted input.
- [ ] Check synthetic tracked and untracked secrets, ignored dependencies, oversized files, links and special files across all layers. No forbidden bytes enter storage, logs or service calls. Required omissions, conflicts and traversal hazards hold without dispatch.
- [ ] Inject membership, content and index changes during capture. One retry yields a coherent input or repeated drift holds. Compare original branch, index and working files before and after, allowing only injected user edits.
