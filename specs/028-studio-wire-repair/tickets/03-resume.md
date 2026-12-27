# 03: Resume an interrupted Studio repair safely

**What to build:** Restore the saved repair and continue only on explicit Resume.

**Blocked by:** 02

**Status:** pending-dependencies

Part of #641. See specs/028-studio-wire-repair/spec.md (story 3) and contracts/decisions.md in that feature. Verify through Studio browser and authenticated HTTP with temporary Git and controlled external services.

- [ ] Restart after a saved edit. Observe no automatic dispatch, then resume once without repeating the edit. Reject stale authority, uncertain effects and exhausted limits.
- [ ] Exercise opening a dirty repository through verified repair in Studio, record actual controlled and live evidence separately and confirm the original checkout is untouched.
