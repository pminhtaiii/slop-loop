# 01: Reconcile the two skill trees

**What to build:** `.agents/skills` and `.claude/skills` hold identical skill content. One tree is canonical, chosen with evidence from history and the tooling that reads each. A sync step copies the canonical tree to the other, and a repository-policy check fails on drift or on a skill missing from one tree. Today several skills differ, among them `build-spec`, `code-review`, `handoff`, `codebase-design`, `domain-modeling` and `ask-matt`.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [ ] The canonical tree is named, with the reason recorded in the ticket's handoff
- [ ] Every differing file is reconciled to the newer intended content; no local adaptation is lost
- [ ] One command syncs the trees, and a check fails on content drift and on a missing skill, with tests for agreeing, drifted and missing cases
- [ ] The check runs in the existing repository-policy CI lane
