# 05: Inspect a private trace from the evaluation console

**What to build:** Display 02 attempts with 03 descendants under 04 failure guarantees for story 5 of specs/013-langsmith-tracing/spec.md.

**Blocked by:** 03, 04

**Status:** pending-dependencies

- [ ] Drive controlled console evaluation and refresh. Verify the rendered private link identifies the correct root with agent, model and tool descendants. Reject malformed, foreign and mismatched URLs. No stale link on resume or late completion.
- [ ] Keep the latest valid private root link when a child send fails. Omit the link separately for disabled tracing, root rejection and failed URL resolution. Never issue public-share requests or claim complete delivery. Compare console outcomes and effects with tracing off.
- [ ] Repeat 02 whole-host traffic interception through the console with model and tool canaries. Assert no raw canaries or credentials in content, diagnostics, responses or markup. With a sentinel host key capture at least one controlled repository launch at the child boundary. Assert the key name and value are absent from the child environment and arguments; no live repository execution.
- [ ] Supply opt-in synthetic send and fresh-process retrieval checks. Record project retrieval and matching hierarchy separately; leave live acceptance pending without credentials or successful retrieval.
