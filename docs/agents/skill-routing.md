# Contributor skill routing

Use `node scripts/agents/skill-route.mjs "prompt"` for an advisory match within these families. A named skill takes precedence. Confirm ambiguous intent before side effects. A suggestion for an explicit-only entry point never invokes it. Ordinary questions and read-only recommendations need no implementation skill.

| Intent | Entry and handoff |
|---|---|
| Interview | Use grilling for rounds of related questions. The explicit grill-me alias delegates to grilling. Choose grill-with-docs to record glossary and ADR decisions. |
| Approved implementation | Use build-spec for 001-009. For later ticket graphs use implement-spec with selected tickets and release sources. A mixed request needs separate scopes. |
| PR | Use pr for description text. Use pr-feedback-loop for authorized publication, monitoring or repair. Drafting text grants no remote permission. |
| Acceptance or review | verify-task checks criteria for handoff or merger. code-review runs independent Standards and Spec axes after session integration. Neither replaces the other. |
| Agent writing | writing-for-agents guides instruction clarity including AGENTS.md. writing-skills adds skill authoring and testing when changing a skill. |
| Sessions | retro analyzes previous work. handoff prepares continuity for another agent. Keep findings private. |

Discovery uses canonical SKILL.md front matter even without a local mirror. A missing name, description or file is unsupported. Keep distinct entry points until measured equivalence justifies consolidation.
