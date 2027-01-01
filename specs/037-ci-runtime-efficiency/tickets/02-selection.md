# 02: Run a smaller runtime check for proven prose-only edits

**What to build:** Show contributors why a head ran smoke or full verification. Preserve independent Studio checks. Covers stories 2, 3 and 8. See specs/037-ci-runtime-efficiency/spec.md and contracts/decisions.md for the verification and release boundaries.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Demonstrate an explicitly reviewed inert document edit with base-owned selection and a real nonempty smoke run. List the allowed path, consumer review, mode, selected and omitted files and counts. Prove the reduced result cannot satisfy a full request.
- [ ] For mixed edits, policy edits, renames across boundaries, symlinks, unexpected bytes, incomplete history, empty diff, changed modes, main, manual and local runs, prove full selection. Refuse invalid candidate or artifact identity. No untrusted input may choose the reduced mode.
- [ ] Exercise a missing emitted file, empty smoke list and a failing smoke test. All fail runtime-tests with actionable evidence. Verify the unchanged build, contributor, Studio and approval decisions on the same fixtures.
- [ ] Keep reduced mode off until the approved full-inventory amendment and rollout evidence exist. Demonstrate with one runner and compare the full reference for the same head.
