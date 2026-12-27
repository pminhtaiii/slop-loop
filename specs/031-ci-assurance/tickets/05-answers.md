# 05: Verify a repository answer across indexing and reopen

**What to build:** Drive the seeded checkout question and a follow-up through production retrieval and persistence in Chrome.

**Blocked by:** None (can start immediately)

**Status:** in-progress

Cover story 7 in ../spec.md under ../contracts/decisions.md. Verify through Chrome and the authorized SQLite-backed session.

- [ ] Build the real SQLite index from the isolated seed. Simulate external calls only. Verify the provider request contains the retrieved source and compare three displayed excerpts and line ranges against independent disk reads.
- [ ] Reopen in a fresh session and verify a related follow-up uses the same authorized history with no repair dispatch. Confirm stored references agree with the UI.
- [ ] Revoke access and prove a new request cannot expose prior excerpts or dispatch against revoked sources. Run both paths on relevant PRs with sanitized reports.
