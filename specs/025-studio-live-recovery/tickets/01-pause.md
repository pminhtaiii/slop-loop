# 01: Pause a live issue repair and resume the same worker

**What to build:** Hold the next dispatch during assessment or admission and resume from Task recovery in the same browser.

**Blocked by:** None (can start immediately)

**Status:** done

Cover stories 1 and 2 in ../spec.md under ../contracts/decisions.md. Use Chrome and controlled authenticated HTTP/SSE.

- [x] A pause request during a bounded operation shows outstanding work, prevents the next dispatch and enables resume only once parked. Failure and expiry leave no resumable worker.
- [x] A current authorized revision releases the same worker once. Stale, duplicate and foreign commands fail closed. Recheck authority after parking. No approval override or repeated assessment. Saved-task recovery still works.
