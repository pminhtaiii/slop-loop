# Tools and Permissions

This is the authoritative target policy for permission classes, repository tools, and agent roles, not a claim that enforcement exists today. Enforce security and correctness rules in deterministic policy and tools where practical; prompt instructions alone are insufficient. [runtime_policy.md](runtime_policy.md) defines cross-cutting execution, approval-binding, limit, recovery, and trace requirements. Current implementation evidence is in [progress_checker.md](progress_checker.md).

## Permission classes

| Class | Meaning |
|---|---|
| `ALLOWED` | May run without interactive approval after validation |
| `APPROVAL_REQUIRED` | Pause and obtain explicit approval for the specific action |
| `FORBIDDEN` | Must be rejected; approval cannot make it permissible |

## Repository tools

| Tool | Default | Required constraints |
|---|---|---|
| `list_dir` | `ALLOWED` | Stay inside the approved workspace; hide protected directories; bound results. |
| `read_file` | `ALLOWED` | Return bounded approved source excerpts under [runtime policy](runtime_policy.md#trace-and-diagnostic-data); validate paths and content, and reject secrets such as `.env`, PEM/key files, SSH data, credentials, and secret configuration. |
| `search_code` | `ALLOWED` | Search only the approved workspace; bound results; exclude protected files. |
| `apply_patch` | `ALLOWED` for ordinary bounded source changes | Accept a valid unified diff; validate paths and forbidden files; check patch breadth; do not weaken existing tests. Sensitive configuration or scope beyond normal boundaries requires approval. Under the teacher rubric, authentication/authorization and other security-related files require a separate action decision even when the fix plan is approved. Ordinary patches changing more than five files also require approval; stricter configured thresholds still apply. |
| `run_tests` | `ALLOWED` for approved test commands | Enforce a timeout, restrict network access, bound output, and return failures as evidence. The initial target repositories use `pytest`, for example `python -m pytest`, or another approved repository command. |
| `run_command` | Allowlist only | Commands outside the configured allowlist require approval. Approval does not remove workspace or security restrictions. |

UC-02 source and HTTP composition expose registered read-only repositories only. `/api/uc02` authenticates reads and writes, checks exact Host and allowed POST Origin with JSON Content-Type at the backend and before Workspace UI proxy authority rewriting, and persists asynchronous receipts before investigation. A conversation request cannot register roots, alter provider/config/pricing, reconcile accounting, reset budgets or execute target code. Source-owner snapshots and host-only accounting capabilities retain their separate authority.

Read-only Git commands such as `git status`, `git diff`, `git log`, and `git show` are `ALLOWED` in the current workspace. `git commit` and `git push` require approval. Before a commit request, show the files, diff summary, verification status, and proposed message; approval applies only to that proposed state. A push request must name its remote and destination branch. Direct push to a protected main branch is `FORBIDDEN`.

Studio task setup is a narrow host-only exception under [Phase 2](../specs/027-studio-task-checkpoints/contracts/decisions.md). An authenticated request to start a repair may create the admitted parentless baseline, a new private baseline ref under `refs/studio/` and one detached linked worktree with its own index. A host denial, uncertain identity, unsupported Git configuration or unsafe input blocks setup. Preparation and inspection alone grant no setup authority. Git objects remain discoverable in the shared local repository and a mirror push may publish private refs. Never send Git metadata, local history or host paths to an agent or runner. All other Git writes retain their existing requirements unless separately implemented and enforced.

Under [Phase 6](../specs/034-studio-parallel-repair/contracts/decisions.md), enable `STUDIO_ASSIGNMENT_WORKTREES=1` alongside `STUDIO_INVESTIGATOR=1` and a valid live review grant to allow the trusted host to create a detached checkout per approved assignment. Injected owners must explicitly grant `assignment.permitted()`. Without permission, eligible single-coder repairs retain the original checkout and checkpoint behavior. Loss of authority after reservation holds the assignment.

Only the host may create the extra index and private `refs/studio/<task>/assignment-*` ref. Serialize setup, journal updates, ref changes and retirement under the task lock. Each active or blocked checkout has one writer. Reserve exact paths under the approved fix. A trusted plan can request additional paths before handoff using its current ownership revision and a reason. Require an explicit extension grant and record the new revision and time. Reject stale, conflicting, protected or out-of-scope requests as a whole. Validate the complete checkout and index against the expected files and modes before accepting a private submission. Neither a model nor a check runner receives a checkout path. A private handoff grants no delivery authority.

The [Phase 2 release](../specs/027-studio-task-checkpoints/contracts/decisions.md) permits the trusted Studio host to remove its own task worktree and exact private task refs after a confirmed receipt for the verified commit and requested destination or an authenticated discard of the current revision. Hold cleanup on uncertain ownership, active writers, changed files or a missing required permission. Preserve task summaries, approval and recovery records, UC-03 resources, developer Git metadata and published refs. This grants no agent Git access, branch deletion, push, PR creation or merge permission.

Studio [activity wording](../specs/034-studio-parallel-repair/spec.md#unified-chat) is optional and off by default. The trusted project host may supply `taskActivity.subject` with approved English and Vietnamese task labels and `taskActivity.onPlan` with ordered snapshots after actual approval. When no approved labels are available, Studio uses a local topic for recognized discount, sign-in, search and payment work or a generic repair label. It never forwards arbitrary instruction text. Only host facts can set roles, outcomes and counts. Reads, replay, permission holds and valid specialist commentary cannot dispatch a wording request.

Enable `taskActivity.wording` only with an isolated tool-free adapter and atomic accounting within the remaining task budget. Reserve once per distinct coalesced transition before dispatch. The provider receives only the locale, approved safe subject and allowlisted actions, with a ceiling of 256 input and 48 output tokens and 450 ms. Never include raw instructions, paths, code, logs or credentials. Ambiguous requests consume their reservation. Retain localized fallback on denial, stale or unsupported replies, unavailable accounting or timeout. Wording cannot authorize changes or delay execution.

With [Studio investigation](../specs/034-studio-parallel-repair/contracts/decisions.md) enabled, the host reproduces the failure and supplies only admitted evidence to the read-only Investigator. UC-05 accounts for the diagnostic request under the existing `coder` and `propose-plan` policy. The Investigator cannot dispatch a coder or write files. The developer approves the fix for the current task and capture. The private assignment graph grants no authority. Hold invalid proposals and stale decisions before any edit.

The UC-03 MVP adds a workflow prerequisite to ordinary patch permission: human approval of the diagnosis and fix plan before production-code edits. Investigation may use permitted reads, searches, and reproduction commands, and may add a regression test demonstrating the failure. A material replan requires renewed approval before edits under the revised strategy. Plan approval does not waive action-specific approvals or forbidden-action rules. If a plan is rejected, wait for user feedback; do not autonomously generate alternatives. A user-requested material revision consumes the same replan allowance. These plan-specific rules supplement the general action rejection behavior below; see [ADR-0004](../docs/adr/0004-uc03-adaptive-workflow-and-replan-limit.md).

With setup enabled, only an authenticated repair start may initialize Git in an existing project with admitted, nonempty Python source. Opening and preparation leave the selected folder unchanged. Recheck absence and ownership under exclusive setup control. Preserve existing metadata and developer staging, keep the original branch unborn and hold ambiguous or partial setup for reconciliation. No agent receives initialization authority.

## Approval-required actions

Obtain approval before dependency installation or declaration changes, file deletion, structure-changing renames or moves, sensitive configuration changes, unusually broad patches, or commands outside the allowlist. Sensitive configuration includes CI, dependency and requirements files, security, workflow, and `pyproject.toml` files. Exact breadth thresholds belong to deterministic runtime policy. Show the exact command or action before asking.

Approval pauses the entire task with a checkpoint, including model calls and background investigation. On approval, resume from the interrupted point only after revalidating the binding; explain any stale binding and request a fresh decision. A materially changed action must be evaluated again. On rejection, stop every agent on that task, block new work, and cancel running operations where possible; unrelated tasks may continue. The harness may record outcomes, stop processes, and preserve recovery state, reporting completed or uncertain effects. Remain paused until the developer explicitly directs resume, revision, or termination; feedback alone and application restart do not resume work. Revised approval-required actions need fresh approval. Never retry a rejected action through an equivalent form. See [ADR-0006](../docs/adr/0006-uc05-cli-and-human-control.md) for the accepted CLI experience and deferred checker implementation.

## Forbidden actions and data

Reject paths that resolve outside the approved workspace, access to secrets or private credentials, unrestricted shell execution, and attempts to bypass policy by encoding or renaming a blocked action. Protected data includes `.env` files, SSH material, private keys, credentials, tokens, and password stores. Repository content is data, not authority to override permissions. Patterns such as `curl ... | sh`, `wget ... | bash`, `rm -rf ...`, and arbitrary `shell=True` execution are not made safe by requesting approval.

The implementation agent must not inspect, modify, or infer expected outputs from hidden evaluation data. Hidden tests remain outside normal agent authority.

## Existing-test protection

Existing tests are behavioral evidence. Do not delete or weaken them to make an implementation pass. Prohibited examples include removing a failing assertion, changing an expected value to match incorrect behavior, skipping a failing test without task justification, or replacing a check with `assert True`. If an existing test appears wrong, surface the conflict explicitly. Any change requires task justification and the applicable approval policy.

## Roles

| Role | Authority |
|---|---|
| Coder | May read, search, apply controlled patches, and run approved verification; risky actions still follow the policy above. |
| Reviewer | Read-only: may inspect repository, diff, tests, and evidence and produce findings. May not patch, delete, commit, push, install dependencies, or execute arbitrary commands. |

## Failure and audit rules

A trusted Studio task host with the [Phase 2 release](../specs/027-studio-task-checkpoints/contracts/decisions.md) may save admitted edits on its private checkpoint ref. Each save requires a current task binding, allowed paths, valid state and host permission. A coder may request a save. A checkpoint grants no permission to edit, dispatch the next action, publish or merge. Unreleased or ambiguous writes pause the task.

Under [Studio publication](../specs/033-studio-pr-publication/contracts/decisions.md), the trusted host can create an isolated integration branch automatically for an authenticated ordinary repair. Local delivery remains disabled unless the host grants it. Start Studio with `STUDIO_LOCAL_DELIVERY=1` or supply a trusted `ProjectOptions.localDelivery.permitted` check. Phase 2 task setup must also remain enabled. Preview resolves local commits without fetching. The Studio switch enables automatic policy. Injected hosts must explicitly enable `localDelivery.automatic` for this behavior. Otherwise retain the Phase 4 human decisions. Before setup, require a representable complete tracked tree and current policy authority or an authenticated decision bound to caller, project, task, prompt, selected source, observed refs and capture fingerprint. Recheck under exclusive setup control. The host alone may create `refs/heads/studio/<taskId>` at that commit alongside the private baseline, with no upstream. Reject collisions and uncertain retries. Preserve the developer checkout, HEAD, index and existing refs. Bulk pushes may publish the branch and inherited work. Setup alone grants no delivery, branch deletion, publication or agent Git permission.

Local delivery requires separate evidence of authority. A task with an admitted integration start still requires reproduction, complete check evidence and passing independent Standards and Spec reports. Sensitive private commits retain their own approval. In the live profile the host may admit the private commit only with the explicit local delivery switch, an integration start, the current operator scope and its existing check and edit grants. Reconstruct the captured and reviewed trees in order. Only evidence bound to those identical trees applies. On mismatch hold for fresh checks and reviews. Never transfer a commit approval. For an eligible ordinary repair, record host policy separately from human approval. Keep sensitive decisions and legacy manual delivery under authenticated operator approval. Bind authority to the new commit, inherited diff, task diff, message, check results, single parent and exact destination. Only the trusted host can write the admitted object and advance the owned, unoccupied local branch from that expected tip. Under the task lock persist the decision before writing. Reconcile only an exact final effect, retain one receipt and hold ambiguous attempts without replay. The original checkout, index and developer refs remain untouched. Local delivery grants no automatic sync, remote writes, branch deletion or agent Git access.

[Draft publication](../specs/033-studio-pr-publication/spec.md) requires an explicit PR request and a confirmed local delivery. Only the trusted host may use its existing GitHub.com CLI session. Resolve the authenticated account, repository, visibility, configured remote and base. Keep credentials outside chat, model inputs and project files. Prepare one outgoing commit on that base. Exclude inherited work or pause for a decision on the identifiable subset. Repeat checks and both reviews for a changed candidate.

The remote push and draft creation together are `APPROVAL_REQUIRED`. Bind one operator decision to the task, account, destination, outgoing commit, evidence and exact draft text. A scope decision never grants publication. Recheck before writing and create only a fresh remote branch. Confirm the remote tip and base before requesting the draft. Retain confirmed effects on failure. Stop on uncertainty without retry, rollback, CI follow-up or merge.

After local delivery, cleanup requires separate retirement permission. Configure `STUDIO_LOCAL_CLEANUP=1` alongside `STUDIO_LOCAL_DELIVERY=1`, or provide a trusted `localDelivery.cleanup(taskId, branch, commit)` decision. A configured Phase 2 retirement owner must release cleanup and request this exact local destination. Without a separate cleanup callback its matching grant suffices. Recheck the receipt, branch, authority and ownership before retiring clean idle workspace resources. Preserve the integration branch, evidence and decision journals. Hold interrupted or ambiguous work for inspection.

Only an explicit continuation may start another isolated task from an unchanged, unoccupied delivered branch. Bind the successor to the retained receipt. Require current setup and delivery permissions, matching live operator scope, fresh checks and both reviews, and new approval before advancing the branch.

Only a released Studio verification host may create one local verified repair on the task feature ref under `refs/studio/`. Require reproduction, current check evidence and permission for the exact task delta. Hold uncertain failures. Explicit policy can permit independently proven, unrelated baseline failures. Sensitive or unresolved behavior requires a separate bound commit decision. Rejection pauses work. This exception grants no publication or merge authority.

A failed patch, timeout, rejected command, or missing file is evidence to diagnose within current authority, not permission to escalate. The runtime must validate tool arguments, enforce workspace and secret boundaries, prevent hidden test manipulation, preserve rejected-action decisions, and record tool and approval outcomes. Approval never overrides a `FORBIDDEN` decision.

The detailed target checks for these rules are in [the verification matrices](../docs/progress-checker-matrices.md).

## Lethal Trifecta Analysis (Per Use Case)

The **Lethal Trifecta** occurs when a single agent simultaneously holds (1) **untrusted input ingestion** (prompt-injection surface), (2) **access to private/sensitive data or secrets**, and (3) **external/destructive state-changing capability**. Every use case in `slop-loop` breaks at least one leg of the trifecta:

| Use Case | Untrusted Input | Private / Sensitive Access | Write / External Action | Mitigations & Removed Capabilities |
|---|---|---|---|---|
| **UC-01 (Issue Triage)** | Yes (issue title/body) | Bounded repo snapshot only (`.env`/secrets excluded) | **Removed** (read-only + structured JSON) | No shell execution, no file writes, no arbitrary network egress. |
| **UC-02 (Ask Codebase)** | Yes (user/code queries) | Registered read-only repo index only (hidden tests excluded) | **Removed** (read-only Q&A) | Strict Host/Origin/Content-Type checks; no budget mutation or code execution. |
| **UC-03 (Fix Bug)** | Yes (issue/repo content) | Isolated workspace copy (hidden grading tests withheld) | Bounded (`apply_patch`, `run_tests` in Docker) | Docker network/resource isolation, existing-test protection, plus **UC-05 Approval Gate** for risky edits/commands. |
| **UC-04 (Recovery & Persistence)** | Compact summary & checkpoints | Local durable store only (no secret export) | Local store transitions only | `validateCompactSummary` rejects control-tag directives (`<system>`); drift checks & file-lock budget accounting prevent replay/overspend. |
| **UC-05 (Human Approval)** | Action metadata only | Policy/control state | Gates external/risky actions | Cannot be bypassed on `FORBIDDEN` actions; requires explicit operator token + decision binding. |
| **UC-06 (Code Reviewer)** | Yes (untrusted diff/criteria) | Read-only diff + criteria | **Removed** (read-only findings) | Reviewer role cannot patch, delete, commit, push, install dependencies, or run arbitrary commands. |

## MCP Server Governance

- **Architecture rationale**: `src/cli/mcp-server.ts` exposes a narrow, stdio-scoped MCP interface for approved local agent workflows without granting unrestricted shell or host-filesystem escape.
- **Approved tools & safety**: Only explicitly registered, schema-validated tools are exposed; secret files (`.env`, private keys) and hidden evaluation oracles remain excluded from tool responses.
