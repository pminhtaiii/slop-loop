# UC-04 question sessions — question-session-store/1

## Ownership and records

Q1/Q4/Q5/Q11–Q14 authorize a versioned additive question adapter under UC-04 persistence ownership. Reuse `atomicWrite`, containment and cross-process locks; optionally reuse the LangGraph saver for graph checkpoints. Do not coerce questions into `feature | bugfix | refactor`, UC-03 StatePort or dollar-valued repair accounting. The durable question owner is authoritative; graph checkpoints and conversational summaries alone are insufficient.

Store outside all target roots with host-only access and finite host-configured quotas. Persist schema/checksum/version, session/task/run/turn/clarification IDs, used task/operation IDs, original goal/constraints, bounded sanitized conversation/projection, examined binding/snapshot/manifest/config/profile/model/pricing identities, source-reference metadata and sanitized results. Maintain consumed and reserved counters in integer micro-USD/tokens/work/active-time units, with each reservation identity, kind, maximum work, bound task/run/operation, dispatch uncertainty and exact settlement state. A restored reservation never derives authority from a client string or aggregate counter snapshot.

Use monotonic session versions, exclusive cross-process ownership and compare-and-set transitions. An interrupted/corrupt/truncated/linked/mismatched record fails closed. Capture inputs once and detach them. Missing state for a previously used identity cannot create a fresh ledger. A process lease/epoch fences late work from a prior runtime; elapsed clocks and runtime timers are reconstructed rather than serialized as capabilities.

## Write ordering and replay

Persist accepted operation receipt and reservation before effects. Record dispatch/possible dispatch and trusted settlement; commit the final result before acknowledging completion. An idempotency key is scoped to the authenticated operator/session operation namespace, bound to canonical method/path/payload (including expected version), and retained durably. Lookup precedes current-version checks. Same key/same request returns the original receipt/status; same key/different request or stale new request returns conflict with zero effects. Polling does not dispatch.

Only explicit new-task and switch-repository commands create a fresh task allowance. Follow-up, clarification, compaction, rebind, restore and repeated configuration load retain accounting. Cancel ends task activity; close/expiry revokes session activity. All preserve unsettled holds and replay receipts, and neither creates replacement work.

## Recovery and reconciliation

Restore state for inspection automatically; every new investigation requires explicit valid continuation. Never replay provider calls automatically, even if a persisted dispatch confirmation is missing. Dangling operations become interrupted/accounting-pending. A definitely unstarted operation can be released only through authoritative owner facts; uncertain launch/usage remains held. Reconcile via a host-only, operation/reservation/provider/config-bound receipt; duplicate settlement is idempotent, conflicting or forged settlement refuses. Conversation HTTP has no reconcile, reset or arbitrary budget-increase endpoint.

Persist operation start and finite active-time allowance before effects. Settled active time uses trusted monotonic observations. Downtime and human waiting do not count as active time; unknown pre-crash active time remains conservatively reserved, not zeroed or inferred from a wall-clock delta. Clock rollback/configuration changes cannot reopen exhausted allowance.

Restore pending clarification and exact turn identity. Re-admit source coordinates into a new run through current guarded immutable reads. Changed/missing/revoked source returns stale/blocked; explicit rebind keeps task budget. Historical answers retain examined revision and do not become current evidence. Source owner retains protected immutable bytes; the session store retains references, not general raw prompt/tool/source dumps.

The implementation exposes `reconcileQuestionServiceAccounting` only to trusted host assembly. It checks the persisted operation's attributed reservation IDs and exact session/task/run/turn, current provider/model/configuration and pricing identities before restoring an engine for settlement and committing via CAS. Invalid/conflicting receipts leave storage unchanged. Repeated exact settlement cannot add charges twice. Cancelled/closed task activity stays revoked after settlement; reconciliation does not replay investigation or grant a new budget. Portable engine `reconcileQuestionBudget` is a lower-level trusted-owner primitive, not a serialized receipt admission boundary.

Monotonic active-time observations may be fractional; durable conservative upper bounds round upward to integer milliseconds within the existing task limit. Validation still rejects malformed fractional checkpoints. Historical operation polling retains that operation's own turn and examined binding; the returned budget is explicitly the task's current cumulative accounting.

## Retention and verification

No automatic TTL or HTTP deletion in v1; keep history until explicit operator cleanup under finite mandatory storage quotas. Stop new writes before effects when quota cannot be reserved. Cleanup must retain unresolved accounting and required replay protection. Closing does not imply deletion or completion. Forbidden protected data cannot be retained as conversation/result merely because storage is private.

Required distinct-process crash points: reservation before dispatch, possible launch before response, response before settlement, settlement before result, result before client acknowledgement. Verify persisted identity/counters/holds and zero provider replay separately. Also cover duplicate/conflicting requests and settlements, concurrent processes, repeated restarts, pending clarification, config/pricing mismatch, corruption, source drift/revocation and closed sessions. These are controlled crash observations, not live-provider durability or quality acceptance.

## Post-acceptance conversation revision (2026-12-13)

T043 retains lifecycle intent but drops validated legacy user-only rows on restore. Reject malformed or mixed formats and oversized projections. A changed prompt configuration retains the existing digest refusal for incompatible execution. Never migrate allowances or replay calls. Rebind clears prior pairs and source coordinates. Repository switching starts isolated memory. Retain only safe completed prose with explicit outcome, never error turns or tool data.

T043 uses question-session-checkpoint/2. A v2 record with an orphan row is invalid. Only v1 admits validated user-only rows for discard.
