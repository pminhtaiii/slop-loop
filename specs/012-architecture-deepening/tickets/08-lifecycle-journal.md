# 08: Encapsulate Docker lifecycle journal

**What to build:** Use 05's record operations in a journal bound to store, host and workspace across provisioning, activity and recovery.

**Blocked by:** 05

**Status:** pending-dependencies

Source: specs/012-architecture-deepening/spec.md, story 8 and Testing Decisions. Planning only; specs/012-architecture-deepening/contracts/decisions.md governs release.

- [ ] With controlled hosts and temporary storage, round-trip existing sealed lifecycle records through all three callers. Missing records keep their baseline result; compatible records survive reopen.
- [ ] Wrong host or binding, altered digest and malformed seals cannot authorize recovery or replace the last valid state. Simulate interrupted publication and verify atomic visibility.
- [ ] Journal alone owns paths, sealing, opening and binding checks. Callers no longer take storage locks or construct record paths. No live Docker execution required.
