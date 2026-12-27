# 01: Start an isolated repair from a Studio instruction

**What to build:** Bind the instruction to the selected task through the authenticated Studio flow.

**Blocked by:** None (can start immediately)

**Status:** in-progress

Part of #641. See specs/028-studio-wire-repair/spec.md (story 1) and contracts/decisions.md in that feature. Verify through Studio browser and authenticated HTTP with temporary Git and controlled external services.

- [ ] Observe one admission through normal Studio composition with trusted dependencies and a valid instruction. Preserve injected hosts.
- [ ] Deny missing configuration, blank or oversized instructions, duplicate starts, stale selections and cross-task replay before execution.
