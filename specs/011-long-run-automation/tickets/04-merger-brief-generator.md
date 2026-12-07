# 04: Merger-brief generator

**What to build:** a command writes a merger brief from:
- a coordinator-supplied criteria body;
- a checkout path;
- a base ref.

It fills the candidate section from git: branch, full and short head SHA, base SHA, checkout path and the changed-file list. It rewrites every `<base>..<head>` placeholder in the criteria body to the actual range, so no brief carries a stale commit.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [ ] The generated candidate facts match `git rev-parse` and `git diff --name-only` for the checkout
- [ ] Range placeholders in the criteria body are replaced; a literal SHA that differs from the head or base is reported as a warning
- [ ] Output follows the existing merger-brief layout (Candidate, Role, Criteria, Output)
- [ ] Tests use temporary git repositories
