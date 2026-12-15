# Scope and release

On 2026-12-15 the user chose Prototype A across UC-01 through UC-06, explicit workflows, HTTP actions and SSE with per-run replay. They requested the development planning workflow and GitHub tracking, delegating ticket decomposition and paired publication. They explicitly agreed to 014-conversational-agent-ui, Studio browser journeys and controlled HTTP/SSE journeys. The continuation request resumes this work.

Planning, independent review and paired ticket publication only. Readiness describes dependencies. Implementation, live runs, changes to owner authority and merging require separate authorization. The coordinator proposes the in-memory bounds, retry timing and staged default switch in the spec for the short demo window. The scripted prototype supplies visual guidance only.

## Implementation Releases

- **2026-12-15 (Tickets `01` & `02` released):** User explicitly authorized implementing and completing tickets [`01-questions.md`](../tickets/01-questions.md) and [`02-repair-approval.md`](../tickets/02-repair-approval.md) with the shared activity/SSE contract (`GET /api/activity/:id`), conversational Studio routes (`/conversation*` preserving the existing default `/` until Ticket `06`), controlled Studio browser and HTTP/SSE journeys, independent verification/review, and PR creation on `feat/ui-conversation-questions-repair`. Tickets `03`–`06`, live provider runs, changes to owner authority, and merging remain separately gated.
