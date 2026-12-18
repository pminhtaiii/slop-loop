# 03: Reconcile the final patch and checks after reload

**What to build:** Read one consistent result and inspect what changed in the latest repair attempt. Covers stories 5 and 6.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Use the feature spec and contracts/decisions.md with context/studio.md. Verify in controlled Studio browser journeys at 1280px and 390px against HTTP and activity events. Implementation requires separate release.

- [ ] For a completed Calculator snapshot remove pending plan and running indicators throughout the panel. Show a recorded passing or failing baseline accurately. Only when baseline evidence is missing say “Baseline evidence unavailable”. Missing observations never prove success or failure.
- [ ] Expand the current authorized diff and changed files as inert text. Prefer workflow report evidence with existing top-level fallback. Distinguish proposed from applied using explicit application evidence. Without a diff state its absence.
- [ ] After a later patch invalidate earlier verification and review badges until matching new results arrive. Distinguish failed, incomplete and implemented-unverified from completed. Show bounded failure context and safe next action when supplied.
- [ ] Reload the matching experiment and compare status, baseline, patch, checks and review with the confirmed result. Older, foreign, conflicting same-version or unavailable reads cannot replace confirmed facts or unlock another start. Mark uncertainty until reconciled. Assert no replayed execution.
