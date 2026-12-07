# Decisions and Release Gates: Long-run automation

## Authorization — 2026-12-07

After the 2026-12-07 retrospective, which focused on "being able to automate the procedure for long running tasks", the user asked to "go and implement the new rules for me, and also cover the findings from the earlier retro". That releases tickets 01–04, at the source and controlled-test tier, by Codex workers with independent mergers and PR-first publication under the coordinator's standing authority.

## Bootstrap gate

This feature is written in the ticket format of feature 010 before that feature's planning gate exists. The user's request stands in for the two-reviewer planning gate for this feature only.

## Not released

- Automated merges without the user's per-PR authorization.
- Decision rules that approve model-authored plans without explicit user approval of the rule.
- Any real provider or campaign run as part of testing.
