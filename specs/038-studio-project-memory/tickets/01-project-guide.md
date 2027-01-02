# 01: Manage a private project guide across Studio sessions

**What to build:** Let a developer save a topic pointing to a permitted file and reuse it for a related read-only question in a new product session. Include user controls from the first persistent write.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Source: `specs/038-studio-project-memory/spec.md`, stories 1, 2. Verify through Studio browser and runtime host under Testing Decisions. See `contracts/decisions.md` in the same feature. Planning only, separate implementation authorization required.

- [ ] Open a temporary Python project immediately with no scan, execution, provider call or checkout change. In Studio create a pointer, inspect its human origin and evidence, restart and see it guide discovery with fresh citations.
- [ ] Show edits, preserve and unpreserve, deletion, disable, re-enable and confirmed clear across reloads. Disabled investigations bypass guide and cache. A cleared guide stays disabled and empty. Never modify instructions.
- [ ] Reject wrong operator, project substitution, moved root, unsafe or excluded links, malformed inputs and unauthorized mutations before returning any protected metadata. Hide newly denied targets. Flag stale preserved hints and omit them from prompts.
- [ ] Exercise simultaneous revisions, disk failure, corrupt records and interrupted writes through the host. Show conflicts and failed saves accurately, retain the last complete revision and keep ordinary questions available.
