# 04: Prove bounded private export during outages

**What to build:** Harden the single-run path from 01 independently of graph installation for story 4 of specs/013-langsmith-tracing/spec.md.

**Blocked by:** 01

**Status:** pending-dependencies

- [ ] Seed canaries in payloads, nested results, errors and configuration. Inspect requests and diagnostics: none appear except the required authentication header. Redirects never forward credentials.
- [ ] Simulate throws, rejections, 429, 500, hangs and saturation. Prove execution returns before transport settlement, original errors survive, capacity and deadline match the spec, timeout aborts requests, no retries or unhandled rejections occur and later healthy export succeeds.
