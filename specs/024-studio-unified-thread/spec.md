# One Studio thread from a question to a verified fix

## Problem Statement

An operator who asks why checkout applies a discount twice has to choose a workflow, carry context to a repair and wait through operations that look idle. Two clicks separate approval from continuation. A specialist's progress message can look like proof that a change worked. An imported issue makes the gaps particularly visible.

## Solution

Open a dark conversation for the configured project. Type a question, a repair instruction, a triage request or a GitHub issue link in one composer. Follow the work as it happens. Decide on the proposed repair in the thread and read a short account of what changed. Open Review for the evidence. Keep existing Studio routes available during adoption.

## User Stories

1. As an operator, I want a project sidebar, searchable recent threads and a pinned composer so I can return to work without selecting a mode.
2. As a developer, I want an answer with citations tied to the examined revision so I can inspect the source.
3. As a reporter, I want to request triage or describe a bug in plain language so that Studio can ask for missing facts without starting an unintended fix.
4. As a developer, I want to reply “Okay, fix it” to an explanation so the repair uses the right context without retyping.
5. As an operator, I want to paste an issue URL and have the report and comments checked against the approved project so a clear request can proceed without a redundant start prompt.
6. As a maintainer, I want a concise diagnosis and plan with one Approve and continue action so I can authorize exactly the work shown.
7. As a maintainer, I want to request changes, reject a plan or compare a revised strategy so a new approach cannot inherit old approval.
8. As an operator, I want to know which specialist has the work, why it moved and what tools ran so I can follow delays and corrections.
9. As an operator, I want to reopen a thread after a disconnect or stop ongoing work so I can regain control without duplicate actions.
10. As a reader, I want timely public commentary from the assigned specialist so I can understand discoveries while waiting.
11. As a developer, I want a plain-language result with an optional diff and check evidence so I can judge the outcome without dismissing a verification dialog.
12. As a reporter, I want to see the last confirmed progress and an actionable reason when work stops so I can tell an unavailable provider from a failing check.
13. As an operator, I want issue repairs to use the same visible handoffs, decisions and completion rules as text repairs so I can trust both entry points.

## Implementation Decisions

### Conversation and routing

Add an opt-in Studio surface alongside the existing routes. Keep one registered store, existing authentication, operator scope, project selection and external processing disclosure. Use the established language selection for English and Vietnamese UI text. The thread is a view of a product session. Each task can have multiple runs. Keep up to 20 recent conversations in tab memory scoped to operator and project. Never evict unresolved work to admit another request. Clear local views on identity change. A reload may lose local history. Preserve existing owner recovery and admission locks.

Use the existing intake classifier and target resolution for new text, issue intake for a supported URL, and the owning session for clarifications and follow-ups. A direct request to triage or explain takes precedence over a report's request to edit. No speculative parallel dispatch. Use validated assessment for triage, cited retrieval for questions and the admitted isolated host for repair. A short affirmative repair request requires an unambiguous prior subject, current target, explicit user intent, sufficient repair facts and fresh admission. Resolve the reference without inventing quotations or weakening intake validation. Clarify ambiguity inline. Reject unavailable capabilities safely.

Issue text is evidence. A bare link asks Studio to handle the report within existing authority. Revalidate operator, repository identity, pinned revision, approved issue, current report and comment digest, configuration and start authorization. Only an eligible preauthorized repair can skip isolated-start consent. Otherwise stop and explain what is missing or use existing explicit consent where permitted. Do not infer permission from a link, model output or browser field. GitHub access remains read-only.

### Decisions and execution

Investigate and reproduce within policy. Show the failure, suspected cause, affected files, intended fix and checks before production edits. Expand evidence on demand. One deliberate click explicitly requests approval of the displayed version and subsequent continuation. Submit the decision first. Only after confirmed acceptance, revalidate owner state and submit the separately authorized resume once. Retain distinct idempotency keys, presentation digest, decision reference and expected versions. Never resume from a draft, stale action, generic reply or page load. On uncertainty lock further mutations and reconcile by authoritative read. Offer Continue only for a confirmed approved, still-paused and unchanged task. A new decision requires a new presentation.

Keep the entire task paused at a decision. Request changes sends scoped feedback with explicit revision intent where supported. Reject halts the task until further direction. Preserve ADRs 0004 and 0006, including renewed approval before changed-strategy edits, three material replans per task and cumulative limits. Show new evidence and differences from the previous strategy. Minor adjustments within the approved strategy remain subject to all tool and action restrictions. No new blanket permission.

### Activity and results

Use authenticated, owner-scoped SSE activity IDs available before long work finishes. Bind each activity to its task, run and thread, including successive actions. Retain the last contiguous sequence per activity. On gaps show partial history, hold later events and replay without dispatch. Reconcile expired history with authorized state. Switching threads detaches observation only. Stop requests use supported owner controls and show pending, confirmed or unknown outcomes. Never equate a closed stream with cancellation.

System announces confirmed assignments and their purpose outside folded tool rows. Investigator diagnoses and proposes the initial plan. Coder patches, corrects and replans. Reviewer examines a verified patch through the separate read-only review entry. Scope each role's instructions, evidence and tools to its assignment. Supply the reviewer requirements, diff and check evidence without the coder's private conversation. Roles can share a provider. No narrator call. Show meaningful public commentary, current operation and elapsed time when supported. Expand routine calls, surface failures and show the reason for returning to a specialist.

Stream only admitted public prefixes from the active assignment and turn. Discard drafts on disconnect or supersession. Confirmed activity replaces them. No simulated typing, private reasoning, unrestricted provider payloads or provisional approvals. Preserve reservations, usage settlement, timeout and cancellation rules. Buffered providers and non-streaming question answers still show genuine activity. Never start another model call for display.

Finish with one Assistant message grounded in the owner's confirmed disposition. Describe the change, location, checks and local scope. Show blockers and uncertainty instead of guessing. Review exposes authorized evidence and distinguishes proposed, applied, verified and delivered work. Independent replay requires separate evidence.

## Testing Decisions

Use the agreed Studio browser journeys and HTTP/SSE integration boundary with controlled GitHub, model and repair responses. Follow existing seeded Studio, Auto repair, issue pilot, tool history and reconnect journeys. Exercise the actual UI and HTTP handlers. Assert visible text, accessible controls, request counts, order, identities, permitted effects and absence of unauthorized calls at controlled boundaries. Compare narrow and desktop viewports and keyboard operation. Include negative cases for each ticket. Use new coverage and preserve existing protected journeys. A change to protected tests requires separate permission.

## Out of Scope

No arbitrary repository onboarding, general coding tasks, background execution guarantee, persistent cross-restart history, mid-run steering, new command approval UI, upstream writes, real provider or Docker acceptance, model quality claim or replacement of legacy routes.

## Further Notes

The [decision record](contracts/decisions.md) governs release. Plan against integrated development. The issue pilot's separate live store adapter and its streaming support are not prerequisites or evidence for these controlled journeys.
