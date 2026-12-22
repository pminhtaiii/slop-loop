# Contributor Workflow

For new features, `spec.md`, `contracts/decisions.md` and `tickets/` define scope and authorization; ticket-file status is the task-status ledger. Features 001-009 retain Spec Kit with `spec.md`, `plan.md`, `tasks.md` and their decision records. For authorized helper, documentation or maintenance work without a feature, follow the user's scope without inventing task IDs or planning artifacts. This contributor workflow is separate from the [product runtime](architecture.md).

## Input readiness

Before new edits, follow-up edits or new worker registration, run the [contributor preparation report](../docs/agents/orchestration-tools.md#contributor-preparation). It composes preflight freshness and dirty-path checks with live PR lifecycle status; resolve its blocked or next-branch result before assigning work. Follow [the PR workflow](../docs/agents/pr-workflow.md#branch-and-size) for blocked reports; preserve existing work. For a selected use case, run node scripts/agents/agent-context.mjs assignment --uc UC-03 with its canonical ID, then confirm the reported owner, prerequisites, and approved artifacts. NEEDS_PLANNING and REVIEW_REQUIRED are not implementation authorization. Before implementation, read the selected feature's `spec.md`, `contracts/decisions.md` and ticket files; for features 001-009, read `plan.md` and `tasks.md` instead of tickets. Run planning only when the user requests it or a concrete approved-contract gap blocks safe implementation, and target that gap; do not rerun planning for already-approved work. New features use each ticket's Status (`ready-for-agent`, `pending-dependencies`, `in-progress` or `done`) as the ledger; features 001-009 keep `tasks.md`. Status records progress, not authorization.

## Active-task handoff

Before editing, register the approved coordinator/worker scope and managed session through the [active-task lifecycle](../docs/agents/active-task-handoff.md). It governs shared ownership, verified worker handoff, contributor completion, interruption recovery and archive-before-clear. Keep feature status in ticket files for new features or `tasks.md` for 001-009, and session progress under ignored `.agent-work/`; [active_task.md](active_task.md) is the stable command page.

## Workflow pipeline

```text
new features: /to-spec -> /to-tickets -> validator -> two review lanes -> plan approval -> publish-tickets -> /implement-spec (TDD, merger verification, branch-wide code-review) -> context refresh -> contributor PR/CI
001-009: approved Spec Kit artifacts -> /build-spec -> merger verification -> /speckit-converge -> end-of-batch code-review -> context refresh -> contributor PR/CI
```

For new features, [/implement-spec](../.agents/skills/implement-spec/SKILL.md) owns ticket-frontier dispatch, merger verification and branch-wide review. `/build-spec` owns implementation and convergence for features 001-009. Planning is targeted to a genuine approved-contract gap or user request. The selected integrated batch receives one post-implementation review unless the user opts out.

For explicit GitHub issue requests within agreed scope, [carry the request through decomposition](../.agents/skills/to-tickets/SKILL.md#4-check-breakdown-authority) without a separate breakdown vote. After validation, both independent reviews and recorded plan approval, publish paired issues in the same run through [/to-tickets step 6](../.agents/skills/to-tickets/SKILL.md#6-publish-to-github). Respect local-only, draft and review checkpoints. Repository files govern. Republish with the same prefix after each ticket Status change.

For campaign relay and run preparation, read [campaign relay](../docs/agents/campaign-relay.md) and [campaign run](../docs/agents/campaign-run.md); for paired merge and merger briefs, use `node scripts/agents/merge-pair.mjs --pr <number> --authorized-pr <same-number> [--root <checkout>]` and `node scripts/agents/merger-brief.mjs --checkout <path> --base <ref> --criteria <file> --output <file>`.

## Agent coordination

For every contributor implementation batch, spawn a separate merger sub-agent under the [merger contract](../docs/agents/task-verification.md#merger-integration-and-verification), including coordinator-authored work. Reserve capacity and retain its host identity and candidate-bound verdict. The coordinator does one bounded preflight, then repeats this loop:

1. Recompute the authorized ready frontier from task dependencies and registered owned paths. Serialize shared-path work and record the dependency or path conflict delaying any assignment.
2. For T3 dispatch, consult `orchestrator_capabilities` for supported providers, models, and option descriptors. Use native subagents only when they support the selected model and no options are requested or inherited. Otherwise, use `delegate_task` even for same-provider work, pass options through `target.options`, and verify the returned provider, model, and options.
3. Dispatch every independent authorized assignment in the current frontier concurrently, up to the API batch and concurrency limits, before waiting for any result. Use one batch call when available; otherwise launch independent calls concurrently. When the frontier exceeds capacity, dispatch queued work as slots free. Handle trivial indivisible tasks directly instead of creating a nominal worker.
4. Workers register exact owned paths, stay within them, and update active-task state at meaningful checkpoints. On a concrete blocker, they mark the assignment blocked with the next action and message the coordinator; when done, they send a final handoff. The coordinator waits for events, refreshes state, routes one result at a time to the merger, then repeats the loop.

Before dispatch, classify each criterion as achievable, other-owner dependent or externally gated, with its source and next owner/action. The batch report exposes declared acceptance passages; the coordinator judges scope and prerequisites. Publication of a bounded implementation does not imply task or feature acceptance.

For every new worker worktree, use the [workspace guide](../docs/agents/workspace.md) reservation/bind operations; they own base freshness and checkout verification. Reserve pins an exact fetched `origin/development` SHA before creation, and dispatch stops on fetch or comparison failure. Before editing a reserved assignment, `edit-ready` requires a clean worktree at its exact creation SHA and records a readiness receipt bound to the owner, task, session, checkout, repository, branch, and base; `handoff` rejects missing or mismatched receipts. Readiness cannot be recorded retroactively after edits. This enforces the registered CLI lifecycle and does not prevent arbitrary filesystem writes. Existing-checkout `start` retains its compatibility path. Continuing an existing assigned checkout and merging worker or integration commits are separate operations and do not rewrite the creation base.

For new features, derive the frontier and worker briefs from ticket files through `/implement-spec`. For features 001-009, use the task helper to derive context from `tasks.md`:

```powershell
node scripts/agents/agent-context.mjs handoff --tasks specs/<feature>/tasks.md [--root <checkout>]
node scripts/agents/agent-context.mjs task --tasks specs/<feature>/tasks.md --task T001 --plan specs/<feature>/plan.md [--root <checkout>]
```

These commands report task context only; they never change task status.

**Resume from compact evidence:**

Use the compact assignment list first; run the detailed ledger report when task context is needed:

```powershell
node scripts/agents/agent-context.mjs resume [--tasks <tasks.md>] [--authorization <repo-relative-path> ...] [--root <checkout>]
```

Use `active-task.mjs list --compact` first for owner/task/status/next; filter with `--owner`, `--task`, or `--status`. After interruption, inspect `recovery-report.mjs` before treating an active record as live or stale; the report marks agent liveness `unknown` without host-level evidence. Run `agent-context.mjs resume` only when the task frontier, dependencies, authorization pointers, or detailed verification context is needed. The resume report is read-only; its paths are pointers, not authorization. Check current user direction and the governing decision record before acting, then read only sources needed for the next action. If a read fails, inspect the error and retry once with a bounded supported read of that named source; if it fails again, record the blocker and stop.

Create a managed session directory before coordinated work:

```powershell
node scripts/agents/agent-work.mjs start --session <session-id> [--date YYYY-MM-DD] [--root <checkout>]
node scripts/agents/agent-work.mjs list [--root <checkout>]
node scripts/agents/agent-work.mjs finish --session <date>/<session-id> [--root <checkout>]
```

Keep drafts, worker notes, raw logs, and review snapshots in `.agent-work/<date>/<session-id>/`. Before creating task worktrees or cleaning a run, follow [the dump workspace guide](../docs/agents/workspace.md): worktrees live separately under `.agent-work/worktrees/`, with machine-readable ownership receipts. Keep approved specs, task ledgers, and concise verification records at their canonical paths. Leave a session active while work may resume. Session finish blocks active or blocked assignments whose explicit session matches; reassigned entries are terminal and no longer block the source session. Legacy assignments with unknown sessions block conservatively when their checkout resolves to the active checkout or is unknown; on Windows this includes short-name aliases. Worktree retirement remains checkout-wide: any active or blocked assignment for that checkout blocks deletion, even when it belongs to another session; reassigned predecessors do not block retirement. Cleanup previews by default; only explicitly authorized human action may apply cleanup.

### Task briefs and handoffs

Before worker handoff, follow the [task-verification contract](../docs/agents/task-verification.md). It requires every brief to instruct its worker to invoke the [verify-task skill](../.agents/skills/verify-task/SKILL.md) for the assigned scope and to define an early checkpoint. Worker self-verification precedes handoff and does not replace integration checks, convergence, independent code review or contributor publication.

A concise worker brief names task pointers, intended scope delta, exact owned paths, acceptance commands, exclusions, and where to record evidence. Assign one canonical task ID per implementation worker; extend exact owned paths with active-task.mjs update --add-owned-path <path> --reason <why> instead of creating a pseudo-task. Link to general repository rules instead of repeating them. For parallel work, declare disjoint owned paths and record dependency or path-conflict reasons for serialization. Workers record progress in active-task state and send only the brief-agreed checkpoint, a concrete blocker, or a final handoff as messages. Use the [orchestration output tools](../docs/agents/orchestration-tools.md) for bounded handoff JSON and log tails; a caller-supplied exit observation is not proof that a worker process succeeded. Send one final handoff with the [task-verification contract](../docs/agents/task-verification.md)'s criterion-level evidence and supporting pointers; keep raw transcripts in the session. The coordinator verifies handoff ownership, hashes, integration evidence and pinned review reports; request detail only for gaps or changed inputs. The [merger contract](../docs/agents/task-verification.md#merger-integration-and-verification) governs integration and behavioral verification. Keep one end-of-batch semantic/spec/standards review unless the user opts out. Use [PR-first push-only publication](../docs/agents/pr-workflow.md#publish-a-draft); full local gates remain optional, while GitHub Actions runs regression suites.

### Review snapshots

Freeze a clean committed candidate before merger acceptance and review. Use an isolated checkout while implementers continue, or stop writes until verification ends. Dispatched patches and snapshots stay immutable. Repairs produce a new candidate; retain earlier results against the candidate actually evaluated.

Pin the review to a base/target revision or create a file snapshot:

```powershell
node scripts/agents/agent-context.mjs snapshot --files <repo-relative-path>... [--root <checkout>]
node scripts/agents/agent-context.mjs verify --snapshot <snapshot.json> [--root <checkout>]
```

Before dispatch and reuse, verify snapshots in the intended checkout; match the brief's base, target and diff to the candidate and scope. After ledger or authorization edits, reassess scope and refresh snapshot/factory bindings; hashes alone do not prove authorization. Keep Standards and Spec independent. Track each finding's ID, reproducer, regression coverage, disposition and current SHA. On candidate changes, rerun affected axes; reuse others only after verifying their input hashes against the candidate. Accept only pinned, verified reports. Completion revalidates retained report hashes; changing a report requires a new review record rather than relabelling its old result.

### Skill evaluation evidence

Before each baseline or follow-up evaluation, use `agent-context.mjs snapshot --files ... --root <checkout>` to save that phase's exact source revision and hashes in its own session subfolder. Include the skill, loaded references, and helper source files that can affect the scenario; a no-skill baseline records the source environment and explicitly records that the skill was absent. Store the request, output, checks/exit statuses, and a relative pointer to that snapshot with the result. Verify the snapshot before dispatch and again after the evaluation; if verification fails, mark the result invalid and repeat against a new snapshot. Keep baseline and follow-up artifacts separate and keep each evaluated checkout unchanged while its agent runs. Historical evaluations without snapshots remain labelled unversioned, rather than assigning them inferred hashes later.

## Step 1: Implement with TDD (`/build-spec`)

Use `/implement-spec` for new ticket-based features and `/build-spec` for Spec Kit features 001-009. Implement each ready task in a test-first vertical slice, following [testing.md](testing.md) and the existing-test protections in [tools_permissions.md](tools_permissions.md). Resolve unrelated harness failures before claiming a behavioral RED. Report actual commands and exit statuses, and leave failed or unintegrated tasks unchecked.

The spawned merger integrates one worker at a time, checking exact reserved creation base, ancestry, scope, owned paths, and handoff hashes. It invokes [verify-task](../.agents/skills/verify-task/SKILL.md) on the integrated candidate under the [merger contract](../docs/agents/task-verification.md#merger-integration-and-verification). Follow [local timeout escalation](../docs/agents/verification-evidence.md#local-timeout-escalation) when a local check times out without a concrete result; publish the coherent scoped revision with pending evidence and use exact-head CI instead of local retries. Required behavioral evidence gates task acceptance; refresh affected evidence after repairs and for the final batch. Reviewers retain separate semantic code review and spec/standards findings.

## Step 2: Converge (`/speckit-converge`)

For features 001-009, assess the integrated implementation against the approved spec, plan, and task ledger. New features use `/implement-spec` to check approved spec coverage and ticket criteria before its branch-wide review. If actionable gaps are added as tasks, implement them through the same dependency and verification process, then rerun convergence until no actionable gaps remain.

## Step 3: Code review (`/code-review`)

Honor an explicit user request to skip post-implementation review; do not dispatch review agents for that task. This choice does not waive required task tests, acceptance checks, context refresh, or contributor gates. Follow [testing guidance](testing.md) when reporting verification.

When the user has not opted out, wait until all selected tasks are implemented and integrated, then review that pinned batch once against [backend code standards](code_standard.md), other applicable conventions, and the originating specification. Do not review tasks separately. Keep Standards and Spec findings independent and maintain the shared finding ledger. Record the outcome with `node scripts/agents/pr-workflow.mjs record-review --receipt <file.json>`; contributor PR completion requires a stored receipt for the current head. If findings require corrections, batch the authorized fixes, rerun affected focused checks and convergence, then review the completed correction batch once. Resolve blocking findings within the authorized scope and rerun only the review axis whose inputs changed; reuse another axis only after verifying its input hashes against the candidate. Final acceptance may consume pinned, verified reports. Before contributor completion, record the separate registered merger's current-candidate criterion verdict through [retained verification evidence](../docs/agents/pr-workflow.md#retained-verification-evidence); two-axis review does not substitute for it.

## Context refresh

After implementation and verification, update affected context documents from inspected code and test evidence, preserving their existing format. Follow [context maintenance](../docs/agents/context-maintenance.md) for the update-plan format, preview/apply commands, and failure handling. Review semantic consistency and report validation before finishing the active task.

## Step 4: PR and CI (`/pr-feedback-loop`)

For a read-only documentation eligibility observation on an existing published pair, use `node scripts/agents/paired-merge-eligibility.mjs --root <checkout>`; see [the preview policy](../docs/agents/pr-workflow.md#documentation-eligibility-preview). It reads exact paired revisions and public check evidence without saving records or fetching. `ELIGIBLE_PREVIEW` remains an observation with `mergeEnabled: false`; human merge authority and normal contributor gates still apply.

While a resolving PR is under review, verify every ticket acceptance criterion and record the paired stable key, public resolving-PR URL and evidence path. Start the local issue-completion-job.mjs with that exact key, PR and evidence; record its job path and status in the handoff. The retained process waits for both merges, matching trees and passing public exact-head CI, then invokes verified paired completion and marks the configured project item Done. Changed acceptance/evidence/configuration or command failures leave it blocked; inspect status/logs before resume after interruption. The local machine, checkout and credentials must remain available. Submission identity/tree/sync/merge remain required; submission CI is informational. The read-only paired-issue-followup.mjs remains available for diagnosis. Follow [automatic completion](../docs/agents/paired-publication.md#automatic-completion); association, closing keywords, labels, age, merge or CI alone never establish acceptance. Ticket lifecycle remains separate from contributor handoff and human merge authority.

After implementation, refresh affected context before publishing. The approved contributor PR pilot authorizes the coordinator to run the [PR workflow](../docs/agents/pr-workflow.md) for draft creation and updates on `development`; workers do not write remotely. Only `READY_FOR_HUMAN` permits the `ready` command. A human decides each merge; the coordinator may execute it only when explicitly instructed for that PR, after required checks pass, following the linked workflow. Report missing or stale evidence as waiting or blocked, never as ready.

