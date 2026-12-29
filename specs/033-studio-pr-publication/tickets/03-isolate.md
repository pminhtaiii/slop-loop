# 03: Separate the repair from unfinished work before publication

**What to build:** Prepare the exact outgoing commit when the local result includes pre-existing changes, and let the developer decide ambiguous cases.

**Blocked by:** 02

**Status:** pending-dependencies

Part of #646 under #641. See ../spec.md stories 6–8 and ../contracts/decisions.md. Planning only until separately released. Add independent Unified Chat browser and authenticated HTTP checks with temporary Git repositories, a local bare remote and controlled GitHub CLI, provider and runner responses.

- [ ] Use the preview from 02 with a different pinned base. Exclude unrelated same-file edits, unpublished commits and checkpoint ancestry. Inspect the exact parent, tree and PR diff including deletion, new file and mode change. Preserve the checkout and local delivery.
- [ ] Exercise overlapping changes by a developer, another agent and an unknown author. Pause before rewriting. Show only identifiable required edits for explicit inclusion. Demonstrate approval, decline, takeover and uncertain scope. Never treat a resolution as push approval.
- [ ] Prove equivalent evidence reuse and changed-candidate rechecking with both reviewers. Include a clean Git result missing an unpublished dependency, empty diff, failing check and blocking verdict. Withhold actionable publication for each unresolved case.
