# 02: Answer questions and inspect approvals inline

**What to build:** See why work paused and which action is available within the current repair. Covers stories 3 and 4.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Use the feature spec and contracts/decisions.md with context/studio.md. Verify in controlled Studio browser journeys at 1280px and 390px against HTTP and activity events. Implementation requires separate release.

- [ ] Show the entire clarification group. Keep entered answers through updates, block partial submission and send all answers once. Require matching recorded answers before offering a supported continuation. For no-task intake retain End intake and edit.
- [ ] Display the owner summary and keyboard-accessible exact inspection pages. Missing, stale, expired, mismatched or unavailable inspection or version disables consent. A diff preview cannot substitute for inspection.
- [ ] Approve or reject sends one bound decision with the current digest and request version even on double click. Neither sends a direction. Rejection never implies approval. Show Resume only for an eligible matching owner state and send once on explicit selection.
- [ ] After lost acknowledgement or changed request block stale actions and reconcile by reading owner state. Reopening an approved eligible request restores Resume without another decision. Verify zero automatic retries and no action on replay.
