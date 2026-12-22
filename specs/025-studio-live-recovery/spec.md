# Studio live repair recovery

## Problem Statement

A Studio operator can recover saved task state but cannot hold a live issue repair and find the same work in a new browser.

## Solution

Offer cooperative pause in the unified thread and Task recovery. Keep the repair session on the running Studio service. Reconnect from another Chrome instance to inspect the last confirmed stage and resume the same operation explicitly.

## User Stories

1. As the operator I can request pause while a repair is being assessed so that no next repair step starts after the request.
2. As the operator I can distinguish outstanding work, a settled pause and an approval hold so that I know when resume is safe.
3. As the operator I can reconnect and identify my issue and last confirmed progress before continuing.
4. As the operator I can watch the same session advance through separate approvals and delivery without another start.

## Implementation Decisions

- Apply [task control semantics](../../docs/adr/0007-uc04-task-pause-and-recovery-foundation.md) to a separate, process-local live repair entry in Task recovery. Scope to authenticated operator and current project selection. Use opaque session IDs and revision checks. Keep existing saved-task recovery independent.
- Support threaded issue repair at cooperative boundaries between assessment, admission and isolated execution. Expose pause only where the next dispatch can still be held. Let an admitted operation settle, display pending until parked, refuse early resume. Never claim to interrupt an executing tool. If work ends or fails first, report the actual state. Respect existing deadlines and fail closed on abort or changed authority. Revalidate the issue and grants before further dispatch. No approval, retries or limit increases through recovery.
- Retain bounded server memory for the latest authorized issue receipt and safe progress. Browser disconnect leaves the operation intact. Reauthenticate, check selection and current binding before reconnecting. Reuse the existing read and activity paths. No automatic mutation or approval on replay. Avoid storing credentials or arbitrary transcript in browser storage. On service loss show no live sessions. Unrelated chat history stays tab-local.

## Testing Decisions

Use Chrome and authenticated Studio HTTP/SSE with controlled owners. Count dispatches and distinguish a settled pause from outstanding work, test stale and duplicate actions, cancellation, holds, changed scope, expiry and a fresh browser. Separately record a real synthetic repair in Chrome across browser exit while Studio stays up, under [decisions](contracts/decisions.md).

## Out of Scope

Service restart recovery for a live worker, arbitrary chat transcript persistence and forcible tool interruption.

## Further Notes

A paused worker remains subject to the configured operation deadline.
