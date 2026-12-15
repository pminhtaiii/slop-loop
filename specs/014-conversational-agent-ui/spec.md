# Conversational Coding Agent Studio

## Problem Statement

A presenter reaches “Fix plan explicitly approved” without showing why a booking failed or what the user authorized. The audience sees disconnected status blocks. A developer needs to follow the investigation, check its evidence and decide what happens next without decoding internal protocols.

## Solution

Use [Prototype A](prototype-a.html) as the default Studio layout for all six use cases. Open it locally, replay the booking example, expand activity and switch to Ask codebase. Keep the sidebar, chronological thread, inline evidence, decision point and bottom composer. The example scripts two journeys. Its timers, example data, imaginary answers and simplified consent are illustrative only. The rules below govern real controls.

For the one-week demo, lead with a cited answer about overlap, then explicitly select repair and submit a bug. Show the failing check if available, inspect the proposed action, decide, and follow the new verification outcome. Keep technical detail one expansion away.

## User Stories

1. As a presenter, I want to pick one of six workflows explicitly so that a question cannot accidentally start a repair.
2. As a viewer, I want an early activity update and expandable evidence so that I can follow work before it finishes.
3. As a developer, I want a cited UC-02 answer and a same-session follow-up so that I can check a claim against source.
4. As a maintainer, I want UC-03 to show the failure, plan, applied changes and current checks separately so that I can tell what was actually fixed.
5. As an operator, I want UC-05 to show the full action and let me approve or reject the current request so that consent stays specific.
6. As a reporter, I want UC-01 to ask for missing information and explain its recommendation so that I can assess the evidence before choosing another workflow.
7. As an operator, I want UC-04 to show task state and permitted recovery actions so that I can tell whether work really resumed.
8. As a reviewer, I want UC-06 findings tied to verified work so that unavailable review cannot look like acceptance.
9. As a presenter, I want reconnection to recover missed activity once so that a network glitch cannot repeat a command.
10. As an operator, I want secrets and unrelated runs excluded so that sharing a screen is safe.
11. As a keyboard user, I want reachable actions, readable failures and stable focus so that I can use the conversation at narrow widths.
12. As a developer, I want an optional inspector and clear capability limits so that I can distinguish controlled demonstrations from live evidence.

## Implementation Decisions

### Conversation and authority

- Extend the existing TypeScript Studio and its loopback router. Keep explicit workflow selection, admitted repository/check/model choices and structured fields alongside natural text. Validate required fields before submission. UC-05 opens a specific experiment's current approval. UC-04 selects an existing task. No inference of actions from prose. Offer follow-ups only for supported session turns, clarifications and owner directions.
- Render user request, assistant summary, expandable activity and evidence, then current next action. Use safe text, keyboard-operable disclosure, polite status announcements and stable focus. Keep long code horizontally scrollable inside the artifact. Never hide a consent requirement in the optional inspector. Label controlled data persistently. A missing host, unsupported action or withheld result gets a reason and safe next step.
- Keep the existing HTTP command, admission, validation, timeout, budget and ownership rules. Studio may wrap a long operation in an admitted asynchronous HTTP start returning 202 and an opaque activity ID before awaiting completion. Preserve existing clients. One accepted operation owns one stream, bound server-side to the operator scope, workflow and applicable task/run, experiment or session turn. Allocate before dispatch. Child runs and later turns have distinct identities and histories. Preserve task budgets. Switching view detaches the reader and ignores late frames. Never silently cancel or resubmit work.
- Existing owners remain authoritative for results, approvals, persistence and recovery. Fetch an admitted result or control snapshot once on a relevant event or explicit reload. Keep existing exact-action reads separate. The activity history can neither restore state nor unlock an action. Disable duplicate submissions while pending. On ambiguous command timeout show unknown outcome and reconcile through authorized inspection before permitting a fresh action.

### Shared activity contract

- Serve GET /api/activity/:id as text/event-stream with no-store and immediate flushing. Use streaming fetch with the existing operator header and same-origin checks, including reconnect. No credentials in URLs, page source, logs or browser persistence. Reject invalid caller, foreign binding and unknown ID before reading history or attaching listeners. Recheck admission on each command and evidence read.
- Project actual operation observations before storage. Emit ordered SSE id integers from 1 and JSON containing activityId, sequence matching id, workflow, kind and bounded display fields. Kinds are started, progress, waiting, completed and failed. Waiting ends this operation at a human boundary. A reply starts another. Emit started on admission and progress on an observed stage such as retrieval beginning, before a held downstream result. For an opaque proxy show only observed submission and returned facts. Never simulate tools, tokens or reasoning.
- Allow only fixed stage labels, validated counts, public outcome codes and authorized artifact references. Keep content, diffs, citations and exact pages on their existing scoped reads or admitted operation result. Escape untrusted text, preserve withholding and omit raw payloads, private reasoning, secrets, absolute paths, hidden checks and provider traces from all projections including failures and inspector. Drop invalid optional data. Unknown or malformed frames stop the reader with a visible error and disable actions pending authoritative refresh.
- Keep 256 events per operation in memory, at most 4 KiB each, 64 operations per process. Expire finished histories after 15 minutes or evict oldest finished first at capacity. Refuse new starts before effects if all slots active. Subscribe atomically with replay. On interruption resume with Last-Event-ID at the last contiguous sequence, ignore duplicates, reconnect on gaps, retry at most three times after 1, 2 and 4 seconds. Heartbeat comments every 15 seconds, treat 45 seconds of silence as interruption. Stop on terminal, access denial or exhausted retries. Detach on disconnect and bound slow readers by disconnecting them for replay.
- Reject invalid or future cursors. For evicted prefixes, expired histories or restart show history unavailable and offer an authorized current-state read where supported. Never infer success from EOF or replay a POST. No periodic status polling in the new Studio flow. Preserve unrelated console behavior.

### Workflow boundaries

Use [Studio's current host rules](../../context/studio.md). For UC-01 retain verified evidence and limits. UC-02 remains read-only with process-local session continuity. UC-03 distinguishes proposed, applied, verified and reviewed versions. UC-05 requires all five owner summary elements, unchanged inspectable pages and current request/control versions, page count and presentation digest. Reject only records rejection. UC-04 respects task authority across runs. UC-06 requires admitted post-verification review and displays only authorized evidence. An unavailable backend must remain unavailable.

## Testing Decisions

The user approved two boundaries. Test external behavior with deterministic controlled owners and real Studio routing. Each workflow slice can mount its conversation independently through the shared contract above with controlled siblings. Reuse one implementation when integrating. The final switch requires all real slice integrations.

- **Studio browser journeys** extend the workspace UI DOM and approval-host precedents with a browser against local Studio. Assert visible order, accessible controls, submitted actions and outcomes at desktop and 390 px. Hold a downstream step until progress is visible. Check disclosure, focus, switching, stale state, malicious text and missing capabilities. Compare hierarchy and interaction to Prototype A without pixel matching.
- **Controlled HTTP/SSE journeys** extend workspace UI routing, security, resilience and approval-host tests. Read incremental bytes through the server before releasing a held result. Exercise each slice with split frames, duplicate replay, a disconnect across completion, wrong caller and isolated operations. Count effects at the controlled owner. Exercise retention, silence and capacity with controlled time. Assert no secret sentinel in responses or rendered output, no repeated mutation and no periodic status requests.

## Out of Scope

No general autonomous chat, automatic cross-workflow handoff, model token streaming, WebSockets, new execution permissions, durable conversation store, full restart guarantee, provider campaign, evaluation-console redesign or visual polish pass. Controlled evidence cannot establish live model quality or backend restart recovery.

## Further Notes

See [scope and release](contracts/decisions.md) and the [ticket ledger](tickets/). Prioritize the question and repair demo for rehearsal. Keep the existing default until the integrated journeys pass.
