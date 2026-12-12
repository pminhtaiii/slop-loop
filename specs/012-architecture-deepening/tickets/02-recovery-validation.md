# 02: Unify recovery and replay validation

**What to build:** Use the trusted context from 01 in replay-tail, patch recovery, workspace eligibility and operation lookups.

**Blocked by:** 01

**Status:** pending-dependencies

Source: specs/012-architecture-deepening/spec.md, story 2 and Testing Decisions. Planning only; specs/012-architecture-deepening/contracts/decisions.md governs release.

- [ ] At public port methods on both adapters, replay an interrupted confirmed attempt twice: return the same recorded outcome with one effect. Preserve existing pending or refusal results for unconfirmed, mismatched and terminal cases.
- [ ] File-backed reopen after interruption yields the same permitted recovery and no duplicate settlement. Preserve intentional attempting-only cases; never promote unrelated evidence.
- [ ] In pnpm run lint fixtures, no-restricted-syntax rejects hand-built currentClaimStatus properties in migrated store and fake modules, accepts the trusted-context owner and leaves unrelated foundation contracts unaffected.
- [ ] Characterize patch recovery, workspace eligibility and operation lookup separately through their public callers on both adapters where supported. Compare each result to the pre-change fixture: matching confirmation before status persistence must agree with recorded dispatch where eligible; attempting-only paths retain their prior refusal or hold. Mismatched evidence grants no work, write or relaunch. Read-only lookup never settles or resumes.
