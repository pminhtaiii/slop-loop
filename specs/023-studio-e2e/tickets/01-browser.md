# 01: Run critical journeys from a seeded Studio

**What to build:** Cover stories 1–3 through the real application with an accessible first journey and a repeatable local runner.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

See ../spec.md and ../contracts/decisions.md.

- [ ] Run pnpm test:e2e:smoke twice in Chrome. Authenticate, import the seeded issue, check routing and open citations against the source. Assert no unintended repair.
- [ ] Provide pnpm test:e2e plus core, integration and focused selection. Cover E01–E35 using existing and new browser flows with supporting integration probes. Map each ID to evidence and limits. Run additions incrementally, fail on missing tests and clean up state.
- [ ] Keep local runs deterministic and independent of live accounts. Verify failure reporting and retained diagnostics without raw secrets.
