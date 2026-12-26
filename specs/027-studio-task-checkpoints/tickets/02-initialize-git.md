# 02: Prepare existing code without Git history

**What to build:** Extend the isolated repair path to projects without commits.

**Blocked by:** 01

**Status:** pending-dependencies

Part of #643. See specs/027-studio-task-checkpoints/spec.md (stories 3) and contracts/decisions.md in that feature. Implementation released under the Phase 2 decisions. Verify through Studio browser and authenticated HTTP tests with temporary Git repositories and controlled services.

- [ ] Picker, profile reload and capture distinguish absent Git and unborn HEAD from invalid metadata under unchanged admission safeguards. Opening creates no Git metadata. Authorized repair initializes once without prompting under the released policy. Verify an unborn user branch, unchanged files, no staged content, and a usable task.
- [ ] Cover existing unborn HEAD, empty folders, enclosing repositories, concurrent initialization, inaccessible metadata and interrupted setup. Never overwrite Git state or dispatch on unresolved ownership.
