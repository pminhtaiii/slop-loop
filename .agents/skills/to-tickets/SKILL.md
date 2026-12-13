---
name: to-tickets
description: Break a spec or conversation into repository ticket files with blocking edges and frontier-aware readiness.
disable-model-invocation: true
metadata:
  source: https://github.com/mattpocock/skills/tree/3e16bfae
  upstream-commit: 3e16bfae
  local-adaptation: repository-files-and-dependency-aware-readiness
---

# To Tickets

Break a plan, spec, or conversation into a set of **tickets**: tracer-bullet vertical slices, each declaring the tickets that **block** it.

Repository files are the source of truth. Read [planning workflow](../../../context/planning.md) for applicable review gates and the feature's `contracts/decisions.md` for authorization. Features 001-009 retain their existing Spec Kit workflow. Every ticket file must be published as a paired GitHub issue using [issue tracker guidance](../../../docs/agents/issue-tracker.md) and the five [canonical triage labels](../../../docs/agents/triage-labels.md).

## Process

### 1. Gather context

Read `specs/<feature>/spec.md` and its linked research, data-model, contract and decision notes, using the current conversation for additional context. If the user supplies an issue reference, read its full body and comments as supporting input; retain repository files as the authoritative artifacts.

### 2. Explore the codebase (optional)

If you have not already explored the codebase, do so to understand the current state of the code. Ticket titles and descriptions should use the project's domain glossary vocabulary, and respect ADRs in the area you're touching.

Look for opportunities to prefactor the code to make the implementation easier. "Make the change easy, then make the easy change."

### 3. Draft vertical slices

Break the work into **tracer bullet** tickets.

<vertical-slice-rules>

- Each slice cuts a narrow but COMPLETE path through every layer (schema, API, UI, tests): vertical, NOT a horizontal slice of one layer
- A completed slice is demoable or verifiable on its own
- Each slice is sized to fit in a single fresh context window
- Any prefactoring should be done first

</vertical-slice-rules>

Give each ticket its **blocking edges**: the other tickets that must complete before it can start. A ticket with no blockers can start immediately.

**Wide refactors are the exception to vertical slicing.** A **wide refactor** is one mechanical change (rename a column, retype a shared symbol) whose **blast radius** fans across the whole codebase, so a single edit breaks thousands of call sites at once and no vertical slice can land green. Don't force it into a tracer bullet; sequence it as **expand–contract**. First expand: add the new form beside the old so nothing breaks. Then migrate the call sites over in batches sized by blast radius (per package, per directory), each batch its own ticket blocked by the expand, keeping CI green batch to batch because the old form still exists. Finally contract: delete the old form once no caller remains, in a ticket blocked by every migrate batch. When even the batches can't stay green alone, keep the sequence but let them share an integration branch that all block a final integrate-and-verify ticket; green is promised only there.

### 4. Check breakdown authority

When the user explicitly asks to create, file or publish GitHub issues for agreed scope, they delegate the breakdown within that scope. Record the request in `contracts/decisions.md`, show the breakdown as a progress update and continue through steps 5 and 6 without waiting for another vote. Reuse an already approved breakdown. This never authorizes implementation.

Pause for unresolved scope, conflicting dependencies, or a requested review checkpoint. A draft-only or local-only request never permits GitHub writes. Otherwise, if the user has not delegated or approved the breakdown, ask the questions below before proceeding.

Present the proposed breakdown as a numbered list. For each ticket, show:

- **Title**: short descriptive name
- **Blocked by**: which other tickets (if any) must complete first
- **What it delivers**: the end-to-end behaviour this ticket makes work

When approval is outstanding, ask the user:

- Does the granularity feel right? (too coarse / too fine)
- Are the blocking edges correct: does each ticket only depend on tickets that genuinely gate it?
- Should any tickets be merged or split further?

Resolve requested changes before writing tickets.

### 5. Write the repository tickets

With an approved or delegated breakdown, write one file per ticket under `specs/<feature>/tickets/NN-<slug>.md`, numbered from `01` in dependency order (blockers first). Run the validator, complete both review lanes and record plan approval before publishing through step 6. Use the local template below. Give every blocking edge an exact ticket number from this folder; use `None (can start immediately)` for roots. Preserve existing ticket identities and statuses when revising an approved breakdown; report changed dependencies for reassessment.

The **Status** line in each ticket is the task-status ledger, with exactly four values:

- `ready-for-agent`: all blockers are `done` and the brief is otherwise agent-ready.
- `pending-dependencies`: at least one blocker is unfinished.
- `in-progress`: an authorized implementer has started the ticket.
- `done`: every acceptance criterion has passing applicable evidence.

Work the **frontier**: tickets whose blockers are all `done`. Recheck blocker state before assigning readiness or starting work; after blockers complete, the authorized ticket workflow may promote the child to `ready-for-agent`. A shared component is a blocker only when required work cannot proceed through the agreed mock/stub contract; preserve independently implementable slices. Missing or unknown blockers require repair before readiness, rather than being treated as complete.

Return the spec path, ticket paths, blocking graph and current frontier. Check that every user story is covered by a ticket with testable acceptance criteria, and send the files through the applicable two-reviewer planning gate before implementation. Readiness records dependency state; `contracts/decisions.md` separately owns implementation authorization.

### 6. Publish to GitHub

Honor draft-only and local-only limits. Otherwise, after validation, both independent review lanes and recorded plan approval pass, run this mandatory command in the same run without another confirmation. A dry run or a list of local files is not publication. If blocked, report the failed gate or GitHub error and the retry prefix; never mark partial publication complete.

```powershell
node scripts/agents/publish-tickets.mjs --feature specs/<feature> --key-prefix <feature-stable-prefix>
```

Retain the same prefix on retries and updates; each ticket's stable key is `<feature-stable-prefix>-<NN>`. Inspect existing paired markers/receipts before selecting a prefix. The command publishes in dependency order through the paired publisher, reconciles native `blocked_by` edges on both repositories, and prints JSON with each key, ticket file, both issue URLs, label and blockers. A partial publication requires retry with the same prefix. Verify returned URLs, assignees and configured project membership, preserving existing project status. Link children to an existing parent as the tracker guidance specifies; keep parent issues unchanged and local ticket numbers as repository graph identities.

The command applies `ready-for-agent` only when the ticket's Status is `ready-for-agent`, or is `pending-dependencies` with every blocker `done`. Done and in-progress tickets receive no triage label. Otherwise it leaves no triage label, including `needs-triage`. Rerun `publish-tickets.mjs` with the same prefix after every Status change. File statuses remain the ledger; publication does not grant implementation authorization.

Hand each worker its paired stable key and both issue URLs from the successful JSON summary. Publication is complete only when every ticket has both URLs and its native dependency edges. Verify every criterion before queuing the exact key, public PR and evidence through [automatic completion](../../../docs/agents/paired-publication.md#automatic-completion). Close a pair only through the completion helper after both resolving PRs merge and its evidence gates pass. Incomplete or dependency-blocked tickets remain open; publication or a partial merge does not establish acceptance.

<local-ticket-template>

# <NN>: <Ticket title>

**What to build:** the end-to-end behaviour this ticket makes work, from the user's perspective, not a layer-by-layer implementation list.

**Blocked by:** comma-separated ticket numbers (e.g. `01, 02`), or `None (can start immediately)`.

**Status:** ready-for-agent

- [ ] Acceptance criterion 1
- [ ] Acceptance criterion 2

</local-ticket-template>

<issue-template>

## Parent

The parent issue's title followed by its reference on the tracker (omit this section when absent).

## What to build

The end-to-end behaviour this ticket makes work, from the user's perspective, not layer-by-layer implementation.

## Acceptance criteria

- [ ] Criterion 1
- [ ] Criterion 2

## Blocked by

- A reference to each blocking ticket, or "None (can start immediately)". Omit this section when blockers were set as native edges.

</issue-template>

In either form, describe behavior rather than prescribing implementation file paths. Include source pointers and agreed verification seams needed for an implementer to find the approved contract. Exception: if a prototype produced a snippet that encodes a decision more precisely than prose can (state machine, reducer, schema, type shape), inline it and note briefly that it came from a prototype. Trim to the decision-rich parts, not a working demo, just the important bits.
