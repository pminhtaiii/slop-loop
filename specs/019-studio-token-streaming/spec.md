# Studio token streaming for repair conversations

## Problem Statement

During a long repair, a user can see tool activity but may have to wait for an entire proposal to understand a change of direction. Repeated success rows can also obscure a failed check that explains why the Coder returned.

## Solution

Keep one chronological conversation. Show the runtime objective immediately, then let the assigned specialist explain meaningful developments as safe text becomes available. Keep failure details visible. Let readers expand routine work on demand. An interrupted sentence must never look like a completed repair.

## User Stories

1. As a user, I want the current objective and elapsed time before the first word so I know who is working.
2. As a user, I want findings, changes of direction, blockers and handoffs in sequence so I can follow a revision without commentary on every call.
3. As a reader, I want consecutive successes collapsed with accessible details so I can skim or inspect them.
4. As a reader, I want failures visible even after a successful retry so I can see why work changed.
5. As a user, I want to start reading eligible specialist messages during generation so I can understand progress sooner.
6. As a user, I want complete updates on incompatible routes so my choice of model does not break chat.
7. As an operator, I want previews isolated from private data and execution authority so I can trust confirmed results.
8. As a returning user, I want one correct message after interruptions or reconnects so I never act on stale drafts.
9. As a user, I want an eligible final answer to appear progressively and confirmed results to remain authoritative.
10. As an operator, I want the same repair calls and accounting rules with a slow or disconnected reader so observation cannot change the repair.

## Implementation Decisions

### Inline activity

Extend feature 018 in UC-03 Studio repair only. Use the existing orchestrator, commentary tracker and shared chat. On an admitted assignment or handoff show one runtime objective from approved stage facts immediately, retaining the single active-tool or waiting clock. Identify actual participants only. Keep that row through silence. A heartbeat or draft refresh never resets the clock. Stop timing on holds and terminal states.

Use existing turns for intentions, material observations, uncertainty, new direction, blockers and completion handoffs. Suppress duplicate introductions and routine narration. Confirm failures immediately and request explanation on the next applicable turn. Preserve one validated update per proposal, required factual fallback once and optional silence. Only the runtime establishes results, checks, approvals and completion.

Group adjacent confirmed successes within one assignment into an inline disclosure with counts by activity kind and ordered sanitized details. Even one success starts collapsed. Active, failed, cancelled and unknown outcomes remain separate. Split groups at messages, role changes, failures and holds. Preserve user expansion and focus as events arrive. Rebuild groups from deduplicated retained facts and flag incomplete history.

### Eligible delivery

Select capability by adapter, model, purpose and response format before dispatch. Default off. First target the existing Gemini OpenAI-compatible JSON-object repair route with controlled streamed responses through the real transport. Keep strict schema routes and unverified combinations on their existing completed path. Never loosen an action schema, change provider or send another call to obtain prose.

Request optional commentary first on eligible proposals. Incrementally decode bounded UTF-8 and JSON content deltas using the known envelope and exact commentary path. Ignore reasoning and unrelated fields. For early display accept only complete, independently safe clauses within the text field after an allowed purpose is known. Limit these to a reviewed finite vocabulary of public, role-appropriate intention or direction phrases with no interpolated data or evidence claims. Require an exact decoded phrase and delimiter before emission. The model selects and emits the actual words. Never guess the next word. Hold free-form findings and anything needing full validation for normal completion. This deliberately trades some early coverage for safety. Never split already completed prose into simulated chunks.

Keep the 480 UTF-16 unit commentary limit, evidence binding and ordinary full-response validation. Suppress drafts on ambiguity, duplicate keys, invalid escapes, excess length or unsupported fields. Retract prior previews on invalidation. Reject malformed actions as before. Missing or bad prose alone cannot invalidate an otherwise unambiguous valid action. Preserve byte bounds, abort, deadline, finish checks and usage settlement, including existing failure policy for incomplete usage. No silent redispatch after a stream starts.

For Investigator and Coder, derive the speaker from admitted proposal purpose. For Reviewer require a separately pinned, compatible controlled final-review profile and the existing review owner's authorization, reservation and role checks. Its owner binds the review turn independently of the coder tracker. Only this profile permits optional top-level commentary beside the existing verdict fields. Separate that field at the review boundary before unchanged strict verdict validation. Only the confirmed owner result can establish disposition. Legacy pinned prompts and verdict schemas remain unchanged and completed-only. Missing required profile admission still refuses before dispatch. Include all added prompt bytes in admission and usage bounds.

### Delivery and settlement

Reuse authorized activity SSE with an opt-in named preview event, without an SSE id or retained history entry. Bind operation, run, authenticated scope, assignment, turn, message kind and stable message identity on the host. Send cumulative plain-text snapshots with increasing revisions. Coalesce to the latest pending snapshot per active message, cap each frame at 4096 UTF-8 bytes and discard excess drafts before delaying authoritative events. Preserve the 256-event replay budget, Last-Event-ID, slow-reader eviction and legacy clients.

Render one clearly provisional inline row per identity. Ignore foreign, old-generation, duplicate and older revisions. Settle in place exactly once from canonical validated activity even if wording differs. Close drafts on turn end without a message, cancellation, timeout, rejection, hold, terminal event or disconnect. A closed turn cannot reopen from a late preview. On reconnect restore authorized canonical history only and suppress previews for an already interrupted turn until the next turn. Clear prior state on operator or run change. No durable draft, prompt reuse, telemetry payload or token log.

For the final Assistant answer use the same delivery rules only on an existing eligible user-facing generation after the runtime has established the reported facts. Permit only exact complete public clauses matching those facts within the same preview bounds. Preserve the complete answer's existing limits. Never convert a specialist proposal into a final answer. Current deterministic summaries appear whole. No new final generation. Keep the terminal record authoritative and close any outstanding preview before displaying it.

## Testing Decisions

Reuse the two controlled boundaries from feature 018. Assert observable results against an identical completed-response run.

- Drive the Studio conversation browser journey (tests/runtime/integration/studio-conversation.browser.mjs) through actual authorized SSE with paused fixtures at desktop and narrow widths. Observe text before releasing the next chunk, one final row, keyboard access, stable focus, no horizontal overflow and one polite announcement per settled message. Do not announce each draft.
- Exercise the controlled repair host and pipeline (tests/runtime/contract/uc03-controlled-host.test.ts and tests/runtime/integration/uc03-host-pipeline.test.ts) with scripted provider HTTP bytes, real decoding and validation. Inspect wire events, actions, owner calls, accounting, cancellation and retained state. Use a controlled eligible final-answer producer at the host boundary if no such production turn exists. This proves integration behavior only.

## Out of Scope

Patch or workspace streaming, raw JSON, tool arguments, private reasoning, credentials, extra narration calls, artificial typing, new polling or WebSockets, new persistence, steering, other workflows and changes to repair authority.

## Further Notes

See the [decision record](contracts/decisions.md). Controlled tests establish neither live support nor model quality, restart durability or a production latency gain.
