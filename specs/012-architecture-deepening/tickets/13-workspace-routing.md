# 13: Centralize Workspace UI routing

**What to build:** Keep Workspace UI client and server route descriptions aligned and select local or proxy handling once, without a build step.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Source: specs/012-architecture-deepening/spec.md, story 13 and Testing Decisions. Planning only; specs/012-architecture-deepening/contracts/decisions.md governs release.

- [ ] Through Workspace UI routing tests exercise local and proxy requests including review and recovery. Compare method, path, destination, status and response body with baseline; assert exactly one intended handler.
- [ ] For unknown paths, unsupported methods, missing authorization and handler refusals preserve existing error responses with zero unintended forwards or fallback. Check proxy failures do not retry locally.
- [ ] Client requests match the shared route definitions, existing UI boundary tests pass and the current build-free client still loads. Defer typed-client conversion.
