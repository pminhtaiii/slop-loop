# Decisions and Release Gates: SDD skill workflow

## Authorization — 2026-12-07

The user asked to move the planning and implementation workflow from Spec Kit to Matt Pocock's skills. `/to-spec` replaces `speckit-plan`, `/to-tickets` replaces `speckit-tasks`, and `/implement-spec` with repository skills replaces `build-spec`. They asked for the workflow to be clarified before sending work to a worker.

The user chose:

- repository files as the source of truth;
- new features only (001–009 unchanged);
- retiring `speckit-specify` for new work;
- keeping the two-reviewer planning gate, adapted to spec and ticket files.

The user approved the six-ticket breakdown ("yeah those looks fine, go and implement the new rules for me"). That approval releases tickets 01–06 for implementation, at the source and controlled-test tier, by Codex workers with independent mergers and PR-first publication under the coordinator's standing authority.

## Bootstrap gate

This feature is the first one written in the new format, before the adapted planning gate exists (ticket 04). The user's approval of the breakdown stands in for the two-reviewer planning gate for this feature only. Later features use the gate.

## Not released

- Migrating features 001–009.
- Using GitHub issues as the source of truth.
- Any change to the merger contract, merge authority or CodeRabbit policy.

2026-12-07: the user directed that ticket files are always published as paired GitHub issues (publish-tickets.mjs), closed through the completion helper when the resolving PR merges.
