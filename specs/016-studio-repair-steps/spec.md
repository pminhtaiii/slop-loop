# Studio repair steps

## Problem Statement

During a Calculator repair, the operator waited through long quiet periods, lost pasted requirements and saw a pending plan alongside a completed experiment. A viewer could not tell what the agent had done or when to intervene.

## Solution

Keep Fix bug in one conversation. Borrow the compact action history, expandable evidence and inline decisions familiar from coding agents such as Codex. Put the current request or outcome first and retain a readable history below. Example snapshots of a controlled repair follow. Each line requires corresponding evidence.

```text
1   Waiting for an update · 23s since last update
    ✓ Request accepted
    ▸ Baseline failure recorded · Show check summary

2   Your approval is needed
    ▸ Inspect exact action    [Approve] [Reject]
    After approval → Decision recorded    [Resume]

3   Completed
    ▸ calculator.py · View applied changes
    ✓ Verification passed    ▸ Show checks
    ▸ Review result
```

## User Stories

1. As an operator, I want to follow confirmed steps and open evidence so I can explain progress.
2. As a viewer, I want quiet waits distinguished from running checks and connection loss so I can tell when status is uncertain.
3. As an operator, I want to answer outstanding questions together so I can clarify the repair.
4. As an approver, I want to inspect the exact action and decide separately from continuing so I control execution.
5. As a reviewer, I want the latest patch, checks and review distinguished so I can judge the result.
6. As a returning operator, I want a consistent result after reopening so I do not repeat work.
7. As a reporter, I want each pasted criterion delivered so the repair reflects my request.
8. As a reporter, I want to recover an expired selection without retyping or dispatching twice.

## Implementation Decisions

- Reuse Studio's conversation, activity stream, existing repair owner and approval controls. Derive plain-language summaries locally from admitted observations. Use the existing version and identity checks. Replay is read-only. Never infer execution from time, milestone position or silence.
- Show only existing bounded display fields as inert text. Exclude secrets, raw provider output, private reasoning and arbitrary tool logs. No new transport, persistence, model calls or authority. Clear operator-specific content on identity change.
- Each ticket can use existing controlled snapshots independently. Coordinate edits to the shared repair renderer during implementation. Keep current approval deadlines, exact inspection, admission holds and explicit directions intact.
- See [release boundaries](contracts/decisions.md). Ticket numbers correspond to consecutive story pairs.

## Testing Decisions

Use the roadmap's controlled browser journeys against Studio HTTP and server-sent events. Follow tests/runtime/integration/studio-conversation.browser.mjs and the approval host tests. Assert visible text, focus, expanded evidence, owner payloads and call counts at 1280px and 390px. Use controlled delays and replay. No real provider, container or backend restart claim.
For integration, rehearse Calculator from three pasted criteria through held progress, approval, explicit resume, applied diff, verification and reopen. Expect one start, one decision per prompt, one resume per accepted continuation and identical terminal facts. Retain sanitized browser evidence and record timings separately from any claim of speedup.

## Out of Scope

Other workflows, live Auto, agent redesign, streaming private reasoning, automatic consent, live execution and recording.

## Further Notes

Six-hour target, subject to available observations. Budget 30 minutes to trace event timing, 75 for activity, 60 for decisions, 60 for outcome, 45 for intake and 90 for integrated rehearsal and fixes. At five hours prioritize tickets 01–03 and retain rehearsal time. Defer intake as a whole if necessary and use a preselected valid target with individually checked inputs.
