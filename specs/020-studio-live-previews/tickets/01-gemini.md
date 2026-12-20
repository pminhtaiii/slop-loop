# 01: Enable progressive Gemini repair commentary in Studio

**What to build:** Stories 1, 3 and 4 in spec.md. Enable trusted opt-in streaming through the live repair host, transport and browser. Preserve normal operation when disabled. Follow contracts/decisions.md.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] Confirm the enabled real assembly selects streaming for eligible Gemini requests, retains request and usage accounting and leaves disabled or unsupported requests untouched.
- [x] Deliver at least two distinct safe prefixes before completion in the controlled Studio browser. Confirm exactly one settlement, retraction on divergence, reconnect without draft replay, cancellation and no exposure of unsafe text.
- [x] Reject malformed frames and inconsistent usage. Verify cumulative usage, unchanged proposal validation, one charge and no redispatch.
- [x] Document activation and limits. Run a live isolated Calculator check and record actual preview and finish behavior separately.
- [x] With the live switch enabled, pause controlled provider frames before the first period. Observe “I will” then “I will inspect” in the same provisional browser row before completion for this provider. Legacy controlled mode still emits nothing before the first period.
