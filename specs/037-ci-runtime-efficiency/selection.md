# Runtime shadow selection

Only `docs/studio-docker-performance.md` is eligible. It records historical Docker Desktop measurements. At `cd2c8baf`, searching tracked non-Markdown files for `studio-docker-performance` found no references. The TypeScript project includes source, evaluation and runtime TypeScript. Contributor and runtime discovery in `scripts/ci/test-selection.mjs` reads test paths. Studio relevance and approval in `scripts/ci/e2e-policy.mjs` exclude this filename. Repository-wide policy checks still apply. Recheck consumers before changing the list or introducing a reader.

## Caller contract

The isolated `shadow-policy` job extracts the selector from the event base into a fresh runner temporary directory before any candidate install or build. Its only output is an eligibility mode. The build planner, each worker and the verifier consume that output directly as `SHADOW_BASE_MODE`. Missing policy, unavailable output or disagreement forces full coverage. An inconsistent worker matrix fails. Review the workflow itself before enrollment because the pilot runs on pull request workflow definitions.

Keep the authoritative full job independent. On the shadow runner, verify the checked-out event head, artifact identity and complete source/emitted inventory with `verifyIdentity` and `runtimeTestFiles` before calling `runtimeRoute(files)`. Supply event `HEAD_SHA` and `BASE_SHA` from GitHub, fetch full history and control `RUNTIME_SHADOW_SELECTION=true` outside the candidate. Use the reviewed base controller. An in-process comparison cannot protect against replacing the caller. A missing or different base policy selects full.

The selector checks a unique merge base and accepts exactly one raw, NUL-delimited regular 100644 modification at the reviewed path. The resulting blob must be UTF-8 without NUL. Other diffs, incomplete history, manual runs, pushes and local use select full. An invalid PR checkout or missing required inventory fails. Run the returned list on one runner and publish mode, reason, selected and omitted lists and both lengths. Match mode and the exact requested files before accepting any receipt. Never promote smoke evidence to full.

## Controlled reproduction

Run `node --test tests/ci/runtime-route.test.mjs`, then `pnpm build` and `node --test dist/tests/runtime/bootstrap.test.js`. The same fixture head requests smoke (one selected, one omitted) and full (both selected, none omitted). The fixture compares selection. A real paired timing comparison requires the hosted pilot. The default and rollback leave the switch unset. Activation requires separate contract approval and rollout evidence.
