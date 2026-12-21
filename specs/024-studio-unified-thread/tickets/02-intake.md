# 02: Route text and follow-ups to triage or repair

**What to build:** Use the question session from 01 to investigate a specific problem, then request repair in the same conversation.

**Blocked by:** 01

**Status:** pending-dependencies

Cover stories 3, 4 in ../spec.md. Use the Studio browser and HTTP/SSE checks with controlled owners in Testing Decisions. Apply ../contracts/decisions.md.

- [ ] For an explicit triage-only request show evidence, missing facts and recommended destination without executing a repair. A descriptive question stays read-only. Mixed or uncertain requests clarify or stop without dispatching a fix.
- [ ] Show a direct complete repair and an unambiguous “Okay, fix it” after a cited answer reaching reproduction and a plan in isolation. Recheck current selection, source and authority. Assert one admitted start per request and no edits before approval.
- [ ] Ask for missing facts inline. Ambiguous references, changed revisions, missing host configuration and stale or duplicate submissions cannot start an unwanted or second repair. Preserve the prior answer and block conflicting work while a decision is pending.
