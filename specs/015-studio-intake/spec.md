# Studio Phase 1 · Start work from one message

## Problem Statement

A developer who sees a wrong calculator result must pick a workflow, identify a repository and check set and translate a bug into separate fields. Mistaking a question for a repair can start an expensive experiment. A presenter needs to show what actually ran, including where a human intervened.

## Solution

Choose a prepared Python target once. Type a question or describe a failure in one composer. Auto routes only clear new requests. Show what Studio selected and how to recover if it cannot decide. Keep manual selection usable throughout a provider outage. A recorded demonstration may compress elapsed time while preserving the identity of the run.

## User Stories

1. As a developer I want to choose a prepared local Python repository or Calculator from one list so I can see where work will run.
2. As a presenter I want a fresh buggy calculator for each new repair and the same experiment on reopen so I can rehearse safely.
3. As a developer I want to describe a failure in prose and supply missing facts in the thread so I can start a repair without filling out a form.
4. As a reader I want “Why does subtraction return 8?” to return cited evidence or an explicit lack of evidence without starting a repair.
5. As a developer I want “Fix subtraction. Five minus three gives eight instead of two” to start one investigation without another workflow confirmation.
6. As an operator I want unclear, unsupported or failed routing to stop with a usable next step so I retain control of provider use.
7. As an approver I want to inspect the plan and verification separately, decide and explicitly resume so a chat message never grants authority.
8. As a presenter I want chronological evidence and reliable reconnect so I can show the failure, diff, checks and delivery from one run.

## Implementation Decisions

### Target and composer

Extend the Studio loopback host and conversation view. Offer Local and Demo groups backed by an operator-prepared allowlist. A developer registers an on-disk Python root and compatible existing profile outside chat. Bind a safe display name and opaque versioned selection to the canonical root, revision or seed, profile, and separately admitted UC-02 repository ID and/or UC-03 repository and check-set pair. Show capabilities per target. Never infer the pair by combining first catalog entries. Validate against current owner capabilities, containment, Python profile and check readiness on selection and just before dispatch. Reject changed, missing, foreign or incompatible bindings. Never accept client paths or model commands. Keep authentication and advanced settings in operator setup.

Use a fresh isolated C01 seed for a new custom bug experiment. Preserve the original, including on failure. No automatic issue text or catalog grading. Reopen reads the existing experiment. A repair-only target cannot answer a question via another repository. Keep all six existing manual choices, structured repair form and existing clients operational.

### New requests only

Auto is an operator-enabled exception to feature 014 explicit selection, visibly selected before Send. Explain external processing and possible immediate start. Default to manual when disabled. Use the existing authenticated origin-checked host with a bounded intake operation. Reject empty, oversized (over 4,096 UTF-8 bytes total), protected or invalid input before provider calls. Send only permitted request text and fixed instructions to approved server-side adapters. Exclude repository data, paths, credentials, logs and prior conversations. Deny external processing when policy disallows it. Record sanitized counts, duration, outcome and correlation only. Reserve provider capacity and charge calls/tokens against configured limits including failed attempts. Bound each call by the tighter of configured timeout and 60 seconds. No automatic retries.

One Gemini Decision 2 request per new Auto submission asks independent choice (question, repair, other), in-scope and complete questions. Require exact typed answers, finite normalized probabilities, unique winner and consistent scope. Initial controlled policy requires winning probability at least 0.90 and scope probability at least 0.90. Complete at or above 0.90 permits direct routing. Lower completeness on an otherwise clear repair permits collecting details only. Other uncertainty shows an explicit choice or asks for a rewritten request. Only permit Auto repair on an explicit English imperative. After classification and before extraction, normalize Unicode NFKC, curly apostrophes, case and whitespace. Require a leading whole word fix or repair and refuse any question mark or standalone no, not, never, don't, do not, explain, review, instead, only, or, then or “and also”. Veto takes precedence over all scores and offers manual choice with zero extraction or owner starts. Other wording, languages and suspected mixed or contextual commands should use manual selection. This bounded filter cannot guarantee recognition of arbitrary negation or intent. Test semantics separately before live use. Treat model errors, invalid output, quota, missing configuration or timeout as manual fallback before dispatch. Never silently choose a default. Validate cutoffs on labeled examples before any live enablement. These values are provisional policy, without a measured accuracy claim.

Dispatch a clear complete question through the existing read-only UC-02 session with explicit repository ID and original question. For explicit Fix bug or eligible Auto repair, use the existing Groq GPT-OSS 120B adapter once per submitted draft to extract only goal, observedBehavior and expectedBehavior as exact supporting spans of the current user input. Check nonempty bounds, source offsets, distinct roles and existing bug validator locally. Reject fabricated spans, extra properties and instructions to change target, permissions or commands. A reproduction command is never inferred. Derive all authority and configuration at the host. Send the validated custom bug through existing UC-03 admission.

Apply both gates. High completeness never overrides a missing source span. Low completeness with all three valid fields shows an editable draft with zero starts until explicit Send. Unchanged Send revalidates those spans locally without a provider call. Edited Send uses the one allowed follow-up extraction. For missing facts, ask for the missing fields and show the current draft. A reply supplies those fields in the same pre-admission draft, with one bounded extraction of the combined text and no new classification. Require an explicit Send on the completed draft after a low completeness result. If still incomplete, conflicting or invalid, offer the structured form. Clear on cancel, target change or reload. No durable conversation memory. Active workflow replies, approvals and recovery bypass classification.

### Execution and recovery

Allocate one operator-scoped intake identity before provider work. Bind its idempotency key to normalized input, target version and mode. Replays return the same state, conflicting reuse fails, concurrent sends cannot double-start. Use a new version for a clarification reply. Reserve activity capacity before effects. Carry a stable child key into the existing owner start and expose its activity and experiment or session IDs. Recheck auth, target, limits and current draft before dispatch. Cancel or switching before dispatch invalidates late results. After dispatch detach only. On ambiguous start, disconnect or lost response, lock resubmission and reconcile via authorized owner state. Never replay a start on reload, SSE replay or timeout. If identity cannot be recovered show unknown outcome and require operator reconciliation. No restart guarantee.

Reuse existing activity streams, safe text, current-state reads and approval inspector. Show only observed milestones and current patch evidence. Plan and verification each require their own complete current UC-05 inspection and decision, followed by explicit resume. Stale, missing or rejected consent cannot advance. A new patch invalidates old checks. Preserve the existing execution, budget, isolation and delivery boundaries.

## Testing Decisions

Both seams agreed on 2026-12-17. Each ticket exercises both with simulated providers and controlled owners.

- Studio browser journeys extend the conversation questions and repair suites. Check keyboard use, focus, readable disclosure, visible target, controlled label and no overflow at desktop and 390 px. Assert visible outcomes and actions, including failure recovery.
- Controlled HTTP/SSE journeys extend the activity questions and repair integration suites. Observe requests, owner effects, event order and replay under held responses, malformed frames, wrong scope, stale target and disconnect. Assert no secret sentinel in provider payloads, events, traces or logs. Count calls and starts. Use controlled time.
- Keep a labeled prompt matrix covering clear, missing, mixed, negated and unsupported cases. Simulated scores establish policy behavior only. Live model quality, Docker timing and restart behavior require separate evidence and authority.

## Out of Scope

Arbitrary folder provisioning, TypeScript targets, general memory, cross-workflow follow-ups, automatic triage/review/recovery/approval, model-generated commands, new owner permissions and live execution.

## Further Notes

See [decisions](contracts/decisions.md). Review routing after three hours and stop at four if unreliable. Keep manual selection and the structured form available for the recording. Label controlled evidence and any edits across different runs.
