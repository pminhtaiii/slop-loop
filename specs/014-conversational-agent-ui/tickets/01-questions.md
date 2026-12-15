# 01: Follow a cited repository answer live

**What to build:** Ask a read-only UC-02 question, watch the search and ask a follow-up in context. Covers stories 2, 3, 9 and 10.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Use the feature spec's shared activity contract, Prototype A and both testing boundaries. Implementation requires separate release under contracts/decisions.md.

- [ ] Browser shows the question and real retrieval progress before a held answer, then expandable cited file and line evidence. Unsupported answers show the limitation. A follow-up keeps the session and opens a distinct stream. Expired sessions offer a fresh question without sending it.
- [ ] Controlled HTTP/SSE proves read-only operation, immediate flush, atomic replay across completion, gap recovery and terminal closure. Test duplicate and fragmented frames, invalid/future cursors, silence, bounded retries, eviction, capacity refusal before dispatch and slow reader cleanup against the shared bounds.
- [ ] Missing credentials, foreign operation and invalid origin yield no history. Malformed events disable actions. No secret sentinel or executable markup reaches the page, no status polling or second submission occurs.
