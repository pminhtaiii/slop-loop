# 01: Replay a known Python store case

**What to build:** Give maintainers a cheap offline reference target and case manifest.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

See story 1 and the implementation and testing decisions in ../spec.md. Apply ../contracts/decisions.md.

- [ ] Reset two isolated copies to the same measured revision. Use an in-memory standard-library store with pricing, discounts and orders, pytest and no SQL or external network. A local runner lists case IDs and reproduces the known discount defect while unrelated tests pass.
- [ ] Keep expected evidence outside the checkout. Include a cross-file pricing question, double-discount defect, ambiguous checkout with and without a resolving comment, withdrawn request and unsupported feature. Verify reset discards changes and missing or mismatched targets fail before running tests.
