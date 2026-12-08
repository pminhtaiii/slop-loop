# Runtime Policy Contract

This document defines cross-cutting operational requirements for the planned slop-loop runtime. It is a target contract, not evidence that enforcement exists. [Tools and permissions](tools_permissions.md) remains authoritative for permission classes, tool rules, and role access. [State and memory](state_and_memory.md) remains authoritative for persisted state and checkpoint contents.

## Trusted configuration and protected data

Provider credentials are trusted runtime configuration available only through the explicit provider boundary. They are not model context, repository-tool data, command arguments, child-process environment, traces, or logs. Repository secrets and other protected payloads remain governed by [tools and permissions](tools_permissions.md); a provider credential does not grant tools access to them.

## Paths, commands, and subprocesses

- Resolve repository paths to canonical filesystem locations and verify that each remains inside the approved workspace. Check symlinks and Windows junctions after resolution; write operations must also validate the canonical parent of a not-yet-created path and recheck containment immediately before use.
- Validate each command against a configured executable and argument policy. Pass an executable and structured argument vector directly to process creation. Do not interpolate model or repository text into a shell command, enable shell parsing, or accept an unconfigured executable.
- Run repository subprocesses in a sandbox with workspace-scoped filesystem access, network blocked by default, and explicit CPU, memory, process, time, and output bounds. Give child processes only a minimal configured environment; never inherit the host environment or provider credentials wholesale. Provider network access belongs to the provider adapter, not repository commands.

For the first local Docker slice, repository commands run in fresh per-task containers with networking disabled and dependencies prepared before execution. Missing dependencies are reported as environment prerequisites rather than downloaded during a task. Enforce the repository and scratch write boundary, controlled read-only runtime resources, and denial of other host files. Provider access stays on the trusted host. Do not expose agent files, checkpoints, credentials, hidden grading, or Docker control to repository code. Refuse execution when required isolation cannot be established. Container lifecycle and recovery integration must preserve the same task workspace identity on resume; exact storage and teardown mechanics remain open.

In the real tier, binding a task fills its canonical repository volume from the bound host repository with only permitted regular files, and refuses unless the measured volume revision equals the task revision. After each settled patch, changed files are re-copied while the writer lease is held, so later commands see the patched tree ([workspace mirror](../src/runtime/real-tier-workspace.ts)). The real-tier host receiver applies admitted patches through the workspace filesystem and mirrors the settled revision under the writer lease. Controlled tests use fake Docker; actual C01/C02 observations and their remaining limits are recorded in the [UC-05 evidence](../specs/003-uc05-human-approval/contracts/decisions.md#t020-c02-supported-patch-action-gate-2026-12-04). Fresh bindings validate the original fixture pins, prepare an admitted byte-identical host working copy and retained baseline before issuing TaskContext, and use the measured admitted revision consistently; the bound result records the source-to-admitted revision relationship. Same-assembly rebinds reuse the issued copy without filtering patched bytes or resetting budgets. A fresh UC-03 real-tier assembly without that copy mapping refuses (UC-03 end-to-end reconstruction/restart acceptance remains open under feature 007 G-RESTART, distinct from UC-05 T021 restart implementation in [UC-05 decisions](../specs/003-uc05-human-approval/contracts/decisions.md), which remains open pending post-repair Docker/Merger/CI). The durable adapter readInterruptedAttempt lookup can separately discover an exact task/run/workspace/claim/attempt with detached stored admission and trusted context, distinguishing no outcome from a validated recorded outcome under the owner lock. This read-only observation grants no continuation, effect-reconciliation or settlement authority; stale, foreign or corrupt records refuse. Supplied-state harnesses call the same trusted fixture-driven prepareRealTierTask phase before seeding; its detached returned facts do not let callers rewrite the cached task, copy or allocated IDs.

## Approval identity

Bind each approval to the exact normalized action, repository identity and relevant revision/worktree state, and policy identity/version. Persist that binding with the approval decision. On resume, revalidate all bound identities before execution; a materially changed action, repository state, or policy invalidates the approval and requires a new decision. Approval authorizes only that action.

## Finite limits and interruption

Timeout, output, CPU, memory, process, repair, reviewer-iteration, token, and cost limits must be finite and configured before the operation they constrain begins. Except for accepted UC-03 exceptions and operator profile defaults, numeric values and configuration source remain `OPEN`; this document sets no other defaults. The first UC-03 exception is the limit of three material replans after the initial plan per task (`MAX_TASK_REPLANS` in [`replan-accounting.ts`](../src/uc03/replan-accounting.ts)); a fourth material replan must stop with an incomplete outcome. The second is the clarification round cap of three rounds per task (`CLARIFICATION_ROUND_CAP`, exported by [`clarification.ts`](../src/uc03/clarification.ts) from [`clarification-types.ts`](../src/contracts/foundation/uc03/v01/clarification-types.ts)), after which a new ask is refused.

For real-tier execution, per-run runaway limits from the operator profile are accepted numeric exceptions:
- Model runaway limits: `runLimits.perRunInputTokens` = 400,000, `runLimits.perRunOutputTokens` = 80,000, `limits.totalModelCalls` = 24, `limits.inputTokensPerRequest` = 32,768, `limits.outputTokensPerRequest` = 8,192, `limits.providerTimeoutMs` = 60,000 ms, and `limits.activeExecutionMs` = 900,000 ms;
- Loop limits: `limits.repairs` = 2, `limits.reviewerIterations` = 2, and `limits.materialReplans` = 3;
- Container limits: `commandTimeoutMs` = 60,000 ms, `outputBytes` = 1,048,576 bytes (1 MiB), `memoryBytes` = 1,073,741,824 bytes (1 GiB), `cpus` = 1, and `processes` = 128.

No economic cap applies (operator decision 2026-11-14; no USD budget cap); pricing uses the placeholder table with cost reported as `estimate-unverified`, and unknown cost is reported as unknown, never zero. Replans and restarts do not reset other task-scoped budgets; non-replan tool activity still consumes its applicable finite limits. If a required limit is absent, invalid, or unlimited, reject the affected operation before its side effect.

After interruption, reconcile whether a non-idempotent action took effect before retrying it. Use recorded evidence or inspect the current repository and external outcome; never blindly replay an action whose outcome is uncertain. Retry only when the operation is idempotent or duplicate effects are prevented, as specified by the relevant tool policy.

## Trace and diagnostic data

Record enough metadata to explain a run: stable task/run and event identifiers, timestamps and durations, workflow node, tool or action type, outcome, policy and approval references, and bounded result counts. Approved command details may be recorded only after sanitization and within configured size limits. Do not record raw prompts, credentials, raw tool output, or protected payloads.

Model-visible repository content and diagnostics have separate purposes:

| Data | Model and reviewer context | Trace and logs |
|---|---|---|
| Approved repository source | Bounded file excerpts or search matches after workspace, protected-data, and size checks; include path and revision or digest. Treat content as untrusted task data. | Record references and metadata rather than copying source bodies. |
| Test and command diagnostics | Bounded, redacted diagnostics selected for the current task after output-policy checks. | Bounded, redacted diagnostics or protected-artifact references. |
| Protected data and credentials | Reject access under [tools and permissions](tools_permissions.md); ordinary source access does not authorize secrets embedded in an otherwise permitted file. | Exclude payloads; record only safe rejection metadata. |

An approved excerpt is a validated tool result, not permission to forward arbitrary raw tool output. Sanitize or reject protected content before returning an excerpt; path permission alone is insufficient. Raw subprocess streams and unfiltered tool payloads never enter model context, traces, or logs. When full evidence is needed, retain it only under an explicit artifact-access and retention policy and record an access-controlled reference, size, and digest. Artifact storage does not authorize collecting forbidden data or copying provider credentials. Apply the same content boundaries to final reports.
