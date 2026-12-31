# 01: Watch a confirmed Studio draft against its current commit

**What to build:** Show current check evidence and eligibility limits in Unified Chat immediately after confirmed publication.

**Blocked by:** None (can start immediately)

**Status:** done

Part of #648 under #641. See specs/035-studio-pr-follow-up/spec.md stories 1–3, 13 and contracts/decisions.md. Controlled implementation authorized in contracts/decisions.md. Add independent Unified Chat browser and authenticated Studio HTTP coverage using temporary Git repositories and controlled GitHub, provider and runner responses.

- [x] Start exactly one watch for a confirmed draft. No watch for uncertain publication. Observe the default cadence and configured bounds without model calls.
- [x] With identical empty results allow local-only classification only for a current trusted owner declaration and complete corroborating discovery. Hold stale or contradicted policy.
- [x] Interleave old and new heads, reruns and overlapping reads. Show only current results. Hold partial pages, access errors, ambiguous producers, unknown CI and missing jobs.
- [x] Distinguish optional engineering failures, human-only holds, skipped optional reviews and proven absence of CI. Show local-only limits. Never write or infer readiness from timeout.

Controlled acceptance on dbda265a. Two authenticated HTTP tests, the Unified Chat browser journey and an independent check of persisted observations passed. Account changes hold the live view. Recovery must revalidate stored observations before reuse. Live GitHub behavior remains unverified.
