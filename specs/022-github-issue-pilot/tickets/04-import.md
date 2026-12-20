# 04: Open an issue against a prepared repository

**What to build:** Paste one issue URL in Studio to see its bounded report and pinned project before any model call.

**Blocked by:** 01

**Status:** pending-dependencies

See story 4 and the implementation and testing decisions in ../spec.md. Apply ../contracts/decisions.md.

- [ ] Use the resettable target and controlled read-only GitHub MCP. Accept only canonical HTTPS github.com owner/repo/issues/positive-number for the registered project. Read title, body and ordered paginated comments, record stable identity and digest. Verify commit and checkout before showing ready.
- [ ] Reject lookalikes, PRs, redirects, foreign targets and changed revisions. A missing page, truncation, denial or rate limit shows incomplete or blocked and permits explicit refresh. Browser and HTTP checks show no partial dispatch, token leakage, writes or execution of report text.
