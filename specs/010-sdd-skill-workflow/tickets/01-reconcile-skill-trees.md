# 01: Reconcile the two skill trees

**What to build:** Keep tracked `.agents/skills` canonical and unchanged. `pnpm run sync:skills` makes the untracked local `.claude/skills` a Windows directory junction or a relative symlink elsewhere. An existing correct link is a no-op. A real directory is converted only when every local file exists with identical content in the canonical tree; missing local files are allowed. Drifted or mirror-only files cause refusal with named paths and no changes to either tree. `pnpm run check:skills` is read-only: absent paths and correct links pass, identical real directories pass, and differing real directories fail with named paths. No copied mirror is tracked and no CI check is needed for absent local state.

**Coordinator revision (2026-12-07):** This local-link contract supersedes the original copied-mirror and CI criteria for ticket 01. Tests exercise temporary directories before the separately authorized local conversion against `C:\coding agent`.

**Blocked by:** None (can start immediately).

**Status:** done

- [x] The canonical tree is named, with the reason recorded in the ticket's handoff
- [x] Sync creates the local link, is a no-op for the correct link, and converts only directories containing identical canonical files; it refuses differing or mirror-only files without changing either tree
- [x] Read-only check passes for an absent path or correct link and names differing files in a real local directory
- [x] Temporary-directory tests cover no-op link, absent-to-link, identical-directory-to-link, and refusal for drifted or mirror-only directories
- [x] The local `.claude/skills` is replaced by the link (record observed command output in the handoff, run against `C:\coding agent` only after tests pass)

**Local conversion evidence:** After seven temporary-directory tests passed, `pnpm run sync:skills --root "C:\coding agent"` exited 1 and named 46 differing files. The existing local directory and canonical tree were preserved. Coordinator decision: whitespace-insensitive diffs showed the 46 local files were older Prettier-formatted copies; the canonical tree carries the newer workflow (for example push-only publication and merger contracts). The coordinator moved the local directory to `.agent-work/2026-12-07/claude-skills-backup` (untracked), then `skill-trees.mjs sync --root "C:/coding agent"` printed `Linked .claude/skills -> .agents/skills` (exit 0) and `check` printed `Skill link already points to .agents/skills; no changes` (exit 0).
