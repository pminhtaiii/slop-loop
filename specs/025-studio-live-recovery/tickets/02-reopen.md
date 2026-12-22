# 02: Reopen a repair in a fresh browser

**What to build:** Find the paused issue in Task recovery, inspect the last confirmed stage and return to the same session to follow subsequent progress.

**Blocked by:** 01

**Status:** in-progress

Cover stories 3 and 4 in ../spec.md under ../contracts/decisions.md. Use fresh Chrome and controlled authenticated HTTP/SSE.

- [ ] Close the browser during a settled pause, authenticate again, locate the matching issue and recover the session. Show identity, progress and current actions. No session leaks across operator, project, server replacement or stale selection.
- [ ] Resume once and observe new progress and separate approval or delivery through the original operation. Reopening itself never replays work or grants consent. Unknown and expired receipts fail closed.
