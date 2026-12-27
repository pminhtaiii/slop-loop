# 01: Review a checked Python repair in unified chat

**What to build:** Connect the ordinary Studio launcher to an explicitly configured local repair owner and show both verdicts in unified chat.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Part of #644 under #641. See specs/030-studio-live-review/spec.md story 1 and contracts/decisions.md. Use authenticated HTTP and Chrome with controlled external responses.

- [ ] Select a temporary project in unified chat, submit the admitted instruction, reproduce the failure, apply a scoped coder proposal and run isolated checks. Observe two separate diff-based verdicts and stop before commit. Preserve developer files, index and HEAD.
- [ ] Show a blocker or hold on failed checks, malformed responses or denied authority. No reviewer runs on a failed check. Missing configuration, wrong project or an unapproved instruction cannot dispatch. No reviewer can write or execute commands.
- [ ] Use a pinned free Groq route and bounded isolated runner. Verify durable call reservations and observed usage, refusal on exhausted budget and safe output without credentials. Document opt-in and rollback. Count controlled outbound requests across the coder, both reviewers, retries, restart and a second task sharing one exercise. Include refusals and uncertain dispatches. Hold uncertain operations and prevent a thirteenth call or a breach of any tighter ceiling.
