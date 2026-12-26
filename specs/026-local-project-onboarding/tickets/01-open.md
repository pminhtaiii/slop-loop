# 01: Open a local project and ask about current files

**What to build:** Add a Python Git checkout through the host picker and ask questions immediately in a new Studio session.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

Cover stories 1, 2, 5, 7 in ../spec.md under ../contracts/decisions.md. Exercise Studio browser and authenticated HTTP with temporary Git fixtures and controlled services.

- [ ] Browser opens and reopens the same project across host restart without login, wizard, full indexing or repair setup. Re-adding deduplicates it. Linked worktrees stay distinct. Cancel or unsupported selection creates no record.
- [ ] HTTP rejects forged paths, foreign or expired handles and replaced roots without dispatch. Opening fires no network, model, hook or command sentinel and leaves checkout and environment unchanged.
- [ ] With Docker absent, ask twice across a saved edit and observe updated admitted source with a healthy owner. Separately make refresh unavailable and verify refusal without stale citations. Excluded markers never reach requests, responses or logs. Question service outage shows retry without losing selection. Existing configured and demo journeys still pass.
