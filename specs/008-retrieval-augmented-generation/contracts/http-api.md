# Frontend HTTP API — question-http/1

For examples see the [operator guide](../../../docs/api/uc02.md). Final [UC-02 acceptance](../checklists/live-quality-acceptance.md) covers the frozen version with exceptions. Offline regrading adds no route, response field, evidence authority or automatic retry.

Approved Q6/Q7/Q10/Q11, 2026-12-06, with the subsequent Frontend Q10 amendment below. Implement using `node:http`, bound to loopback. Frontend uses same-origin or a dev proxy. Authenticated operator scope applies to every read and mutation; exact Host checks, and every POST requires an allowed Origin and `Content-Type: application/json` (optional charset parameter). Reject missing/disallowed Origin and non-JSON content types including `text/plain` before any lifecycle/storage/provider effect. No wildcard CORS, redirects or credential URLs. Operator token uses `x-operator-token`, supplied out of band, never query strings/logs/results. JSON body is bounded to 512 KiB while question text remains 65,536 UTF-8 bytes and all smaller conversation/token limits still apply. Lists/history have bounded opaque pagination. No streaming or network deployment is released.

## Routes

Base `/api/uc02` supersedes the previously proposed `/api/v1/questions`, matching the Frontend shared-proxy convention. All IDs are host-issued safe opaque IDs. Frontend sends only registered repository/profile IDs, bounded text, exact continuation references and command controls. Unknown fields and arbitrary filesystem/provider/retrieval/budget payloads refuse before owner effects. The old base is not an alias.

| Method | Relative path | Meaning |
|---|---|---|
| GET | `/capabilities` | Authorized repository/profile IDs and controlled/live readiness |
| POST / GET | `/sessions` | Create / bounded list |
| GET | `/sessions/{s}` | Session/current task/version and bounded history references |
| POST | `/sessions/{s}/tasks` | Explicit new task: repositoryId, optional profileId, question, optional constraints |
| GET | `/sessions/{s}/tasks/{t}` | Task, bounded turn history, examined result and accounting |
| POST | `/sessions/{s}/tasks/{t}/turns` | Follow-up or clarification: question, expectedTurnId, clarificationId when pending |
| POST | `/sessions/{s}/tasks/{t}/rebind` | Explicit same-task current-source rebind with question and exact turn reference |
| POST | `/sessions/{s}/switch-repository` | Explicit repository change plus new task question/profile; cancel and settle previous activity first |
| POST | `/sessions/{s}/tasks/{t}/cancel` | End activity; keep reservations/history |
| POST | `/sessions/{s}/compact` | Deterministic charged projection; no model call |
| POST | `/sessions/{s}/close` | Revoke activity, preserve history/accounting |
| GET | `/operations/{operationId}` | Poll accepted operation, never dispatch |

## Frontend Q10 implementation priorities

Priority changes ordering only; all approved routes remain required. P1: GET capabilities, POST sessions, POST session tasks, POST task turns, GET operation. P2: POST session compact/close and task cancel. P3: GET sessions/session/task, POST task rebind and session switch-repository. Each priority includes auth/Origin/content-type/idempotency/receipt tests; it is not permission to defer safety checks. Ask and follow-up return 202 + operationId only after durable acceptance, including when a result could finish quickly. Polling never re-enters retrieval or model dispatch. Reuse existing HTTP protection patterns, including UC-04/UC-06 surfaces where present; do not infer an endpoint implementation from the convention alone.

Every POST uses `Idempotency-Key`. Existing-session mutations require integer `expectedSessionVersion` in JSON; turns/rebind also bind exact task/turn/clarification where applicable. Persist canonical request digest and receipt before acknowledging or effects. Replay lookup precedes current-version checks; identical retries return original receipt, including after restart, without dispatch. Conflicting payload/version is 409.

Creation may return 201 for immediately committed session state. Long operations return 202 only after durable receipt commit; poll returns 200 with operation status `accepted | running | completed | interrupted | accounting-pending | cancelled | failed` and nullable result. Disconnect/retry does not authorize a new run. Restored interrupted work requires explicit continuation; polling or replaying the original key does not resume it. Commands returning immediately use 200. Source-bearing domain results retain their existing discriminated question schema.

## Envelopes and examples

Success: `{ "ok": true, "result": ... }`. Failure: `{ "ok": false, "error": "SAFE_REASON_CODE" }`. Status: 400 malformed input, 403 auth/authority/Origin, 404 absent, 409 busy/version/idempotency conflict, 413 byte cap, 415 unsupported media type, 503 unavailable owner/storage/provider readiness, 500 sanitized unexpected service failure. Budget exhaustion, clarification, insufficient evidence and scoped not-found are valid domain outcomes inside completed operations; they are not transport failures.

```json
{"repositoryId":"repo-python","question":"Luồng phục hồi xử lý lỗi như thế nào?","expectedSessionVersion":1}
```

POST this body to `/sessions/session-1/tasks` with `Content-Type: application/json`, operator token, same-origin browser headers and `Idempotency-Key: request-1`. Omitted profile selects product large. Illustrative 202:

```json
{"ok":true,"result":{"operationId":"operation-1","sessionId":"session-1","taskId":"task-1","sessionVersion":2,"status":"accepted"}}
```

A clarification continuation posts to `/sessions/session-1/tasks/task-1/turns` with a new key:

```json
{"question":"Tôi muốn hỏi cơ chế retry khi ghi dữ liệu.","expectedSessionVersion":3,"expectedTurnId":"turn-1","clarificationId":"clarification-1"}
```

GET projections expose the host-issued identities, current session version, operation status, existing `QuestionResultV1` as `result` when committed, and separate budget `consumed`, `reserved`, `remaining`, `accountingStatus` (`settled | pending | unavailable`). Missing usage stays unknown/null, never zero. Include profile/config identities, examined binding, evidence tier and canonical validated citation coordinates; no provider secrets, absolute storage paths, raw prompts, rubrics or private source dumps.

Examples are contract illustrations, not delivered endpoint evidence. T033 adds an executable Frontend guide at `docs/api/uc02.md` with exact response schemas/examples synchronized to implementation. Clients retain idempotency keys until receipt discovery, poll at bounded intervals, use current versions for new actions, render claim text as text and citations through safe local links, and show pending/blocked/incomplete states honestly. Model output cannot choose lifecycle operations, scopes or new budgets.
