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

Repository files are the source of truth. Read [planning workflow](../../../context/planning.md) for applicable review gates and the feature's `contracts/decisions.md` for authorization. Features 001-009 retain their existing Spec Kit workflow. Tracker mirrors are optional and use [issue tracker guidance](../../../docs/agents/issue-tracker.md) and the five [canonical triage labels](../../../docs/agents/triage-labels.md).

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

### 4. Quiz the user

Present the proposed breakdown as a numbered list. For each ticket, show:

- **Title**: short descriptive name
- **Blocked by**: which other tickets (if any) must complete first
- **What it delivers**: the end-to-end behaviour this ticket makes work

Ask the user:

- Does the granularity feel right? (too coarse / too fine)
- Are the blocking edges correct: does each ticket only depend on tickets that genuinely gate it?
- Should any tickets be merged or split further?

Iterate until the user approves the breakdown.

### 5. Write the repository tickets

After the user approves the breakdown, write one file per ticket under `specs/<feature>/tickets/NN-<slug>.md`, numbered from `01` in dependency order (blockers first). Use the local template below. Give every blocking edge an exact ticket number from this folder; use `None (can start immediately)` for roots. Preserve existing ticket identities and statuses when revising an approved breakdown; report changed dependencies for reassessment.

The **Status** line in each ticket is the task-status ledger, with exactly four values:

- `ready-for-agent`: all blockers are `done` and the brief is otherwise agent-ready.
- `pending-dependencies`: at least one blocker is unfinished.
- `in-progress`: an authorized implementer has started the ticket.
- `done`: every acceptance criterion has passing applicable evidence.

Work the **frontier**: tickets whose blockers are all `done`. Recheck blocker state before assigning readiness or starting work; after blockers complete, the authorized ticket workflow may promote the child to `ready-for-agent`. A shared component is a blocker only when required work cannot proceed through the agreed mock/stub contract; preserve independently implementable slices. Missing or unknown blockers require repair before readiness, rather than being treated as complete.

Return the spec path, ticket paths, blocking graph and current frontier. Check that every user story is covered by a ticket with testable acceptance criteria, and send the files through the applicable two-reviewer planning gate before implementation. Readiness records dependency state; `contracts/decisions.md` separately owns implementation authorization.

### 6. Mirror to the tracker only when requested

Read the tracker and triage guidance linked above. Publish in dependency order using the paired publisher:

```powershell
node scripts/agents/paired-issues.mjs publish --key <feature-ticket-stable-key> --title "<title>" --body-file <ticket.md> --label <canonical-label>
```

Reuse stable keys on retries and updates after inspecting existing paired markers/receipts. Resolve the driving human from `gh api user`; verify returned URLs, assignees and project membership, preserving existing project status. Use native blocking relationships, or body references when unavailable, and link children to an existing parent as the tracker guidance specifies. Keep local ticket numbers as the repository graph identities.

Apply `ready-for-agent` only when all declared blockers are completed and the brief is otherwise agent-ready; leave that label off unfinished dependencies. `pending-dependencies`, `in-progress` and `done` are file statuses, never extra canonical triage labels. The five canonical labels remain `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human` and `wontfix`.

Keep parent issues unchanged. Hand off each paired stable key and both URLs to the implementer. Verify every criterion before queuing the exact key, public PR and evidence through [automatic completion](../../../docs/agents/paired-publication.md#automatic-completion). Incomplete or dependency-blocked tickets remain open; a mirror or partial merge does not establish acceptance.

<local-ticket-template>

# <NN>: <Ticket title>

**What to build:** the end-to-end behaviour this ticket makes work, from the user's perspective, not a layer-by-layer implementation list.

**Blocked by:** the numbers/titles of the tickets that gate this one, or "None (can start immediately)".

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
