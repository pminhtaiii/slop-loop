# 01: Export an opt-in sanitized run

**What to build:** Give the trusted host an optional LangSmith exporter for story 1 of specs/013-langsmith-tracing/spec.md.

**Blocked by:** None

**Status:** ready-for-agent

- [ ] Disabled, missing or invalid configuration makes no requests and preserves local telemetry. Exercise valid explicit configuration against a fake collector. Only the host-prefixed settings in the spec enable export; never copy them into SDK environment variables. Document why automatic tracing must stay off.
- [ ] Submit a synthetic completed run via the host boundary. Assert project, UUID, timing, allowlisted fields, API destination, header-only key and redirect refusal. Never serialize caller objects.
- [ ] A rejected send leaves the original result intact. Document configuration and best-effort semantics.
