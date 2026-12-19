# Studio agent commentary decisions

The user approved the feature name and both controlled test boundaries for the [specification](../spec.md). The agreed design uses shared chat, functional identities, inline expandable activity, one contextual timer and a deterministic communication policy in the existing orchestrator. Repair is the first workflow.

The user accepted the residual risk of inaccurate commentary with runtime-owned outcomes and no execution authority for prose. Commentary must use existing model turns and degrade gracefully.

The user subsequently requested the full planning workflow, delegating ticket creation, validation, independent reviews and paired issue publication after the planning gate. Use the stable prefix `studio-agent-commentary`. Ticket readiness describes dependencies only. No implementation, live runs or merge are authorized by this record. Token streaming remains open for a subsequent discussion.

On 2026-12-19 the user explicitly requested implementation of tickets `01` (public `#561` / private `#540`) and `02` (public `#562` / private `#541`) at source and controlled-test tier on `feat/studio-agent-commentary-updates` (based on `feat/studio-agent-commentary-plan` `d3f18f6f`). Tickets `03`–`04`, token streaming, live runs and merges remain separately gated.

On 2026-12-19 the user assigned 01 and 02 to a teammate and authorized controlled implementation of 03 and 04 here. Start 03 independently. Release 04 only after 02 and 03 are done. Live runs, token streaming and merge remain outside this assignment.
