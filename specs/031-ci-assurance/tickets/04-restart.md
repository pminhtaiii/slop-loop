# 04: Recover the same approved repair after a server restart

**What to build:** Reuse the real durable repair from 02 and replace the backend process and browser.

**Blocked by:** 02, 07

**Status:** done

Cover story 6 in ../spec.md under ../contracts/decisions.md. Verify through Chrome and durable process recovery.

- [x] Stop after durable patch application and before final delivery. Confirm the old process exited, start a new one on the same store, authenticate in a fresh browser and reopen by recorded identity.
- [x] Verify the same diff and history, exactly one application, no repeated charge or duplicate start, and only permitted explicit continuation. Compare persisted receipts with the displayed final result after another reopen.
- [x] Exercise a stale pre-restart action and foreign operator. Require refusal with no state change. Bound recovery time and retain sanitized diagnostics in CI.
