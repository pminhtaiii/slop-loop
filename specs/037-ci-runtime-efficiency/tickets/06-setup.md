# 06: Reuse CI setup without changing verification policy

**What to build:** Give maintainers one consistent setup for the existing contributor and runtime jobs. Covers stories 5, 8 and 9. See specs/037-ci-runtime-efficiency/spec.md and contracts/decisions.md for the verification and release boundaries.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Demonstrate shared setup in at least one contributor job and one runtime job using the existing single-runner route. Preserve Node and pinned pnpm versions, frozen install, read-only permissions, checkout depth needs, identity checks before candidate execution and no persisted credentials.
- [ ] Compare cold and warm runs. A stale dependency or invalid build must fail, and fresh release-age verification must still run with isolated metadata. Keep runtime outputs uncached.
- [ ] Verify unchanged job identities, policy history, artifact retention, independent diagnostics and Studio triggers. Measure setup duration and report any overhead. Keep Studio workflows outside the refactor.
