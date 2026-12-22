# Scope and release

On 2026-12-15 the user chose Prototype A across UC-01 through UC-06, explicit workflows, HTTP actions and SSE with per-run replay. They requested the development planning workflow and GitHub tracking, delegating ticket decomposition and paired publication. They explicitly agreed to 014-conversational-agent-ui, Studio browser journeys and controlled HTTP/SSE journeys. The continuation request resumes this work.

Planning, independent review and paired ticket publication only. Readiness describes dependencies. Implementation, live runs, changes to owner authority and merging require separate authorization. The coordinator proposes the in-memory bounds, retry timing and staged default switch in the spec for the short demo window. The scripted prototype supplies visual guidance only.


## Implementation Releases

- **2026-12-15 (Tickets `01` & `02` released):** User explicitly authorized implementing and completing tickets [`01-questions.md`](../tickets/01-questions.md) and [`02-repair-approval.md`](../tickets/02-repair-approval.md) with the shared activity/SSE contract (`GET /api/activity/:id`), conversational Studio routes (`/conversation*` preserving the existing default `/` until Ticket `06`), controlled Studio browser and HTTP/SSE journeys, independent verification/review, and PR creation on `feat/ui-conversation-questions-repair`. Tickets `03`–`06`, live provider runs, changes to owner authority, and merging remain separately gated.

The continuation retains both pushed worker commits. Publication uses `feat/ui-studio-questions-repair` because the existing paired branches were pushed from a different checkout without transferable publication accounting. Scope and merge authority are unchanged.

## Ticket 03 implementation release — 2026-12-15

The user assigned ticket `03-triage.md` to Codex in parallel with Antigravity's tickets 01–02, then explicitly agreed to separate triage files and connector handoff for Antigravity to integrate. This releases the independent UC-01 conversation slice, controlled Studio browser and HTTP/SSE journeys, local verification/review and local handoff. The agreed seams are already recorded in the feature spec. Reuse the shared activity contract without changing Antigravity's shared files. A pinned unaltered registry/style dependency from `0b647769` may support isolated slice verification; this is not acceptance of tickets 01–02 or permission to alter their implementation. The default entry, tickets 04–06, live provider runs, owner authority and merge remain separately gated. Shared shell/router wiring is handed to Antigravity; local slice evidence does not claim integrated default or contributor PR completion.

On 2026-12-15 the user separately authorized implementation of tickets 04 and 05 and their controlled browser and HTTP/SSE checks. Tickets 01–03 belong to another contributor. Ticket 06, live runs, owner authority changes and merging remain outside this release.

On 2026-12-16 the user requested ticket 03 alongside follow-up fixes to tickets 01 and 02. This releases integration of the existing UC-01 slice into the opt-in Studio shell, routing and controlled journeys on the shared branch. Ticket 06, live provider runs, owner authority and merge decisions remain separate.

On 2026-12-16 the user requested implementation of ticket 06 following the merge of the intake and loopback fixes. This releases the integrated default and controlled Studio journeys. Live providers, owner authority changes and merging the rollout PRs remain separate.
