# 02: Enforce end-to-end checks across agents

**What to build:** Cover story 4 through the shared contributor workflow.

**Blocked by:** 01

**Status:** done

See ../spec.md and ../contracts/decisions.md.

- [x] Document commands and pre-edit permission in AGENTS.md. Preserve existing hooks and protect existing E2E files and shared fixtures against unapproved modification, removal or rename. Test the guard with allowed and refused changes.
- [x] Add a separate End-to-end run workflow for core and integration on relevant PRs, with manual rerun support. Require current successful evidence for contributor completion and surface failed, skipped and missing checks. Keep slow execution off local commits.
- [x] Verify guard and change detection offline, then inspect the actual CI outcome. Document limitations of local hooks and external enforcement.
