# 02: Resume live reviewer sessions and verify the browser flow

**What to build:** Recover unfinished work, correct a blocked repair and verify the end-to-end flow in real Chrome.

**Blocked by:** 01

**Status:** pending-dependencies

Part of #644 under #641. See specs/030-studio-live-review/spec.md story 2 and contracts/decisions.md. Use authenticated HTTP and Chrome with controlled responses before the coordinator's live run.

- [ ] Reopen idle, explicitly resume only unfinished work, and keep independent role histories. Missing context, uncertain usage, stale evidence and exhausted limits prevent duplicate calls across restart. Interrupt after a saved correction before fresh checks. Reopen idle in Chrome, explicitly recheck once and restore both reviewers with one original coder turn and one round consumed. Hold an uncertain coder outcome without replay.
- [ ] Combine blockers into one scoped correction. After fresh checks, give the incremental diff to both original roles and require explicit dispositions. Preserve unresolved findings. Enforce three shared rounds or a lower limit and the original call ceiling.
- [ ] Provide a reproducible real-browser exercise on disposable Python files with no sample delivery. Record the coordinator's separate live result including achieved stages, model call count, unchanged checkout and any provider refusal. Do not count a controlled result as live acceptance.
