# 04: Keep pasted repair criteria through target expiry

**What to build:** Recover the structured Fix bug draft after an expired selection without losing a requirement. Covers stories 7 and 8.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Use the feature spec and contracts/decisions.md with context/studio.md. Verify in controlled Studio browser journeys at 1280px and 390px against HTTP and activity events. Implementation requires separate release.

- [ ] Paste three distinct criteria into a multiline control. Verify the owner receives all three in order after trimming blanks for LF and CRLF. Preserve semicolon support and existing validation limits. Invalid input shows a correction without dispatch.
- [ ] For confirmed expiry before admission retain the same operator’s draft, identify the expired selection and require explicit valid reselection and submission. No silent fallback or automatic start. Confirm one start against the new selected target.
- [ ] For an uncertain admission preserve the existing hold and status lookup. Never treat expiry as permission for a fresh start. Recover the original activity on confirmed matching replay with no additional copy or dispatch.
- [ ] Changing operator clears draft and selection. Verify keyboard entry and reselection at both widths without storing credentials or drafts in browser persistence.
