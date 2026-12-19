# Studio agent commentary and tool activity

## Problem Statement

“Investigating” tells me where my repair is in the workflow. It leaves me guessing what the agent found, why it changed direction and whether it is still working. A transcript of every file read makes the useful updates hard to find. A confident message from the Coder can also sound like proof that a fix passed verification.

## Solution

Keep one conversation. The assistant introduces the repair and summarizes the confirmed result. Specialists explain meaningful developments in first person under their functional roles. A single expandable row shows current activity. Studio presents verified results separately so the user can tell what the agent intends to do and what actually happened.

For example, after a review requests a correction, Studio shows the confirmed disposition. The Coder adds “I’ll check whether two refresh requests can overwrite each other.” Below that message, “Running authentication tests · 48s · 11 calls” opens the history for this run.

## User Stories

1. As a user, I want to follow the repair in my existing chat so that I can see the request, progress and final answer together.
2. As a user, I want to see which specialist is speaking so that I understand who investigated, edited or reviewed the change.
3. As a user, I want concise explanations of discoveries, uncertainty and changes of direction so that I can follow the work without reading every operation.
4. As a user, I want to see why a repair returns to the Coder so that I can follow corrections after failed checks or review.
5. As a user, I want one compact activity row so that repeated searches leave the conversation readable.
6. As a user, I want to open and close the full run history by mouse or keyboard so that I can inspect earlier tools across specialist handoffs.
7. As a user, I want to see how long the current tool has run so that new progress reports do not hide a long operation.
8. As a user, I want to know how long I have waited for a response when no tool is active so that I can distinguish waiting from execution.
9. As a user, I want confirmed results visually distinct from commentary so that an optimistic prediction cannot be mistaken for approval or completion.
10. As a user, I want a valid repair to continue when narration fails so that missing prose costs no extra model requests.
11. As a user, I want reconnecting to preserve available activity without duplicates so that I can trust the history I see.
12. As an operator, I want activity limited to my authorized run so that other tasks and private tool data stay out of the chat.

## Implementation Decisions

### Conversation and policy

Start with UC-03 repair in [shared Studio chat](../017-shared-studio-chat/spec.md). Preserve existing intake, routing, [repair steps](../016-studio-repair-steps/spec.md), approval controls and recovery. Define a reusable milestone update contract using the [glossary](../../GLOSSARY.md). Only repair produces these new updates in this scope.

The existing orchestrator decides when an update is due. Bind it to the admitted run, actual role, turn and transition. Use functional labels such as Investigator, Coder and Reviewer only for participants. An automated check gets a runtime label. Never invent a speaker from a phase name.

| Trigger | Visible behavior |
| --- | --- |
| Assignment starts or work changes hands | Show the new responsibility once. Combine a handoff and the matching start. |
| Unexpected failure, failed verification or requested revision | Show the confirmed event immediately. Request an explanation of the next action on the next applicable turn. |
| Routine tool calls | Update the activity row. Allow voluntary commentary for a material finding, uncertainty or a change of plan. |
| Approval hold, interruption or terminal outcome | Stop active timing. Show the authoritative state and existing controls. Only confirmed facts enter the final summary. |

For required updates use the existing model turn when available. While waiting, show activity immediately. If no applicable turn exists or commentary is unusable, render a concise fact from the admitted transition. An existing equivalent status satisfies the fallback. Do not repeat the same announcement on replay or carry a pending request into another assignment.

### Authority and failure handling

- Allow one optional, plain-text message of at most 480 UTF-16 code units after trimming (reject oversized commentary before display) per existing proposal with a purpose of intention, observation, change of direction or handoff. Ask for it when required. Keep the original action contract strict and accept existing proposals without commentary.
- Separate the recognized commentary field before checking the action. Discard invalid commentary independently when the action is unambiguously parseable. Reject malformed envelopes, unknown action fields and invalid actions under existing rules. Never recover an action by guessing from broken JSON. Never retry for prose alone.
- Bind factual references to available evidence in the same run. Drop unknown references, inappropriate purposes and unsupported structured outcomes. Keep raw tool output, credentials, internal reasoning and untrusted markup out of the rendered activity. Use approved display summaries and escape text.
- The runtime owns tool status, patch settlement, checks, approval, review disposition and completion. Preserve [UC-03 completion rules](../../docs/adr/0001-uc03-scope-and-completion.md). Commentary cannot advance the graph, grant consent, satisfy a check or supply final evidence. Free prose can still be inaccurate. Label it as specialist commentary and never derive a result badge from it.
- Preserve existing accounting for generated tokens. Add no narration requests. A disconnected viewer or failed activity delivery must leave execution unchanged.

### Inline activity and time

Use the agreed inline layout. Extend admitted Studio activity with correlated start and finish events for actual tools. Existing repair operation hints alone do not establish every tool call. Keep free text out of HTTP hint headers. Bind display events to the authorized activity and run, with stable event and call identities and ordering for replay.

- Collapse by default. Show the current tool and total distinct call count. Expand in place to show all available calls for the run, newest first, with role, safe operation label and observed state. Keep long lists scrollable. Preserve expansion and focus through updates. Keep history accessible after completion.
- Count each invocation once, including genuine retries. Ignore duplicate events and stale starts for finished calls. If calls overlap, show the most recently started active call and indicate how many others are running. On finish return to the remaining active call.
- Show one clock. While active, measure from the displayed call’s start. Intermediate updates leave that start unchanged. If awaiting a response with no active tool, measure since the last distinct admitted update. Transport heartbeats, clock ticks and history interactions never reset it. Do not generate periodic messages.
- On reconnect rebuild from available authorized activity. If start time is unavailable, omit the duration. If earlier history is unavailable, label it partial. Never infer success from silence or fabricate missing calls. Switching runs clears the previous view and rejects late events for it.

## Testing Decisions

Use the two agreed controlled checks. Assert user-visible behavior, owner calls and resulting state. Avoid exact model wording and private policy internals.

1. **Chrome through Studio.** Extend the [conversation browser journey](../../tests/runtime/integration/studio-conversation.browser.mjs) with controlled responses at desktop and narrow widths. Exercise a repair through investigation, revision, verification and completion. Confirm distinct speakers, one collapsed row, keyboard expansion and collapse, retained focus, scrollable history and no horizontal overflow. With a controlled clock, start a check, send progress at 40 seconds and observe 48 seconds at second 48. Finish it, wait 12 seconds and observe only the waiting clock. Hold for approval and confirm the clock stops. Exercise overlapping calls, replay, missing timestamps, partial history and a late event from a different run.
2. **Controlled repair host.** Follow the [host contract](../../tests/runtime/contract/uc03-controlled-host.test.ts) and [pipeline integration](../../tests/runtime/integration/uc03-host-pipeline.test.ts) fixtures. Drive scripted model responses through actual proposal validation and observe emitted activity and authoritative state. Compare identical action sequences with valid, absent and invalid commentary. Require equal action and model call counts, unchanged decisions and accounting of actual usage. Confirm required fallback once, optional silence, rejection of invalid actions, safe rendering of hostile input and no success badge or completion from premature success prose. Disconnect during a check and confirm the same repair outcome.

## Out of Scope

Token streaming and its transport decision are reserved for a separate discussion. Also excluded are a new intent router, rollout to other workflows, mid-run steering, periodic narration, a manual test-update control, a narrator or judging model, new durable history storage and changes to execution authority.

## Further Notes

See the [decision record](contracts/decisions.md). Controlled evidence cannot establish live-model accuracy, naturalness or restart durability.
