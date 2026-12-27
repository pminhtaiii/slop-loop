# Planning and Specification Workflow

This document governs the deterministic workflow for authoring, decomposing, and auditing specifications and implementation plans before implementation begins. It complements the contributor implementation workflow in [workflow.md](workflow.md) and testing standards in [testing.md](testing.md).

Planning artifacts are the source of truth for feature scope. Rushing into implementation with ambiguous, conflicting, or unverified specifications creates compounding rework. This workflow enforces a deterministic creation and review loop that validates planning artifacts and eliminates P0 and P1 defects before implementation is authorized.

## Deterministic Planning Pipeline

```text
/to-spec -> /to-tickets -> validator -> two independent review lanes -> Plan Approved Gate -> publish-tickets
 (spec.md)  (tickets/)                 (no unresolved P0/P1 findings)
```

New features use the following stages. Features 001–009 retain the legacy Spec Kit pipeline described below.

1. **Specification (`/to-spec`)**: Agree the highest existing test seams with the user, reusing explicit agreement already supplied, then write one `spec.md` with problem, solution, user stories, implementation decisions and testing decisions. Link optional supporting notes when needed. Resolve implementation-blocking unknowns.
2. **Ticket Decomposition (`/to-tickets`)**: Write dependency-ordered `tickets/NN-<slug>.md` files. Each ticket defines a verifiable vertical slice, testable acceptance criteria and genuine `Blocked by` prerequisites. Every user story must be covered by at least one ticket.
3. **Validation**: Run `node scripts/agents/planning-workflow.mjs validate --dir specs/<feature>`. A `tickets/` directory selects ticket validation; the legacy `tasks.md` layout selects the existing task-ledger validator. Fix validation failures before review.
4. **Independent Review and Approval**: Complete the Standards and Architecture and Testability and Edge Cases lanes on the same candidate, repair P0/P1 findings and revalidate affected inputs. Record the plan-approved gate only after automated validation and both lanes pass. This quality gate does not grant implementation authority; `contracts/decisions.md` and user approval govern release.

After plan approval, publish tickets through `node scripts/agents/publish-tickets.mjs --feature specs/<feature> --key-prefix <stable-prefix>`; rerun with the same prefix after every Status change.

A feature uses either `tickets/` or `tasks.md`, never both.

The legacy pipeline for features 001–009 remains `/speckit-specify` -> `/speckit-plan` -> `/speckit-tasks` -> validator -> the same two independent review lanes -> Plan Approved Gate. It retains `plan.md`, research, data-model, contracts, quickstart and the `tasks.md` ledger.

---

## Artifact Standards

New features use these repository artifacts; GitHub issue publication on origin only is mandatory and repository files remain the source of truth:

| Artifact | Path | Purpose | Critical Requirements |
|---|---|---|---|
| Feature Specification | `spec.md` | Problem, solution and user stories | Include implementation and testing decisions with user-agreed test seams; every story has ticket coverage. |
| Ticket Ledger | `tickets/NN-<slug>.md` | Vertical slices and dependency graph | Testable acceptance checkboxes, genuine `Blocked by` edges and a valid `Status` in every ticket. |
| Authorization Record | `contracts/decisions.md` | User approval and release boundaries | Distinguish planning approval from implementation authorization. |
| Supporting Notes (optional) | Paths linked from `spec.md` | Research, data model or boundary detail | Include linked inputs in review; separate files are required only when the feature needs them. |

Ticket `Status` is the sole task-status ledger for new features: `ready-for-agent`, `pending-dependencies`, `in-progress` or `done`. Blocking edges express real prerequisites, not a preferred implementation order. Independent slices remain eligible for parallel work subject to ownership and authorization checks. A slice traverses the layers needed for a complete observable outcome; a horizontal schema-only, API-only or UI-only checklist does not satisfy this rule.

Features 001–009 retain the following legacy artifacts before implementation:

| Artifact | Path | Purpose | Critical Requirements |
|---|---|---|---|
| Feature Specification | `spec.md` | Problem statement and user stories | Must define prioritized stories (P1, P2...), testable acceptance criteria, and explicit edge cases. |
| Implementation Plan | `plan.md` | Architecture and technical context | Must comply with [architecture.md](architecture.md), [runtime_policy.md](runtime_policy.md), and [tools_permissions.md](tools_permissions.md). |
| Technical Research | `research.md` | Technical decisions and rationale | Must resolve all unknowns; no unresolved `NEEDS CLARIFICATION`. |
| Data Model | `data-model.md` | Entities and relationships | Maps entities to user stories and persistence schemas. |
| Interface Contracts | `contracts/` | Boundary and API contracts | Defines request/response schemas, events, or port signatures. |
| Quickstart Guide | `quickstart.md` | End-to-end validation scenarios | Runnable validation steps proving feature completion. |
| Task Ledger | `tasks.md` | Actionable work units | Strictly formatted checklist tasks ordered by dependency. |

### Task Ledger Syntax Rules

These syntax rules apply to the legacy `tasks.md` ledger for features 001–009. New features use ticket files and their Status lines instead.

Every task in `tasks.md` must adhere to the canonical checklist format:

```text
- [ ] [TaskID] [P?] [Story?] Description with exact file path
```

- **TaskID**: Canonical sequential identifier (`T001`, `T002`, `T003`...), unique and in ledger order. Dependency checks reject unknown IDs, self-references, and cycles. Supported declarations include per-task `- **Dependencies**:` lists, dependency-section `T002 follows T001`, arrow lists, and Mermaid chains/groups. External gates remain separate from internal task IDs and do not establish delivery or authorization.
- **[P] marker**: Present *only* if the task is parallelizable (no shared unmerged files or uncompleted dependencies). The helper compares normalized ownership within each phase; labeled `Owned Paths` supplies the ownership set when present. Dispatch still requires a ready dependency frontier.
- **[Story?] tag**: Mandatory for user story phase tasks (`[US1]`, `[US2]`...), omitted for setup and foundational phases.
- **File path**: Must name explicit repository-relative file paths for owned implementation and test files. Use slash-separated paths; for a root filename, use backticks or `./` to make ownership explicit. Bare `package.json`, `tsconfig.json`, and `eslint.config.*` are recognized root configuration targets; a labeled `**Owned Paths**:` list also explicitly identifies bare filenames. Absolute paths and paths escaping the repository are invalid; normalize equivalent paths before checking parallel ownership.

---

## Planning Audit and Review Loop

Before declaring planning complete or starting implementation, run automated planning validation and complete both independent review lanes with no unresolved P0/P1 findings. Follow the [Planning Review Workflow](../docs/agents/planning-review.md) for candidate snapshots, report construction, repair evidence, and the quality gate.

### Issue Severity Definitions

| Severity | Definition | Action |
|---|---|---|
| **P0 (Critical / Blocker)** | Defect that makes implementation impossible, inconsistent, or hazardous. Examples: missing required planning artifacts, malformed task lines, cyclic task dependencies, missing file paths, contradictory acceptance criteria, security or permission violations against [tools_permissions.md](tools_permissions.md), or unresolved architectural conflicts. | **Blocks implementation.** Must be fixed before any contributor code is written. |
| **P1 (Major)** | Gaps or ambiguities that risk incorrect implementation or test failures. Examples: unresolved `NEEDS CLARIFICATION` markers, underspecified error handling or recovery paths, missing edge-case criteria, orphan contracts with no implementation task, parallel `[P]` markers with conflicting file ownership, or untestable acceptance criteria. | **Blocks implementation.** Must be resolved or explicitly downgraded by the coordinator with documented rationale. |
| **P2 (Advisory / Minor)** | Non-blocking polish, stylistic improvements, documentation enhancements, or non-critical refactor suggestions. | Advisory. Documented for later cleanup; does not block implementation handoff. |

---

## Subagent Review Dispatch

The coordinator creates separate briefs for the two lanes using the commands in [Planning Review Workflow](../docs/agents/planning-review.md).

### 1. Standards and Architecture Reviewer
- Verifies alignment with repository principles in `.specify/memory/constitution.md` and [architecture.md](architecture.md).
- Validates tool and permission boundaries in [tools_permissions.md](tools_permissions.md) and state policies in [runtime_policy.md](runtime_policy.md).
- Confirms deep module seams and interface locality.
- Checks that tickets form complete vertical slices and that each blocking edge has a genuine prerequisite reason, without imposing artificial serialization. For legacy features, inspect the equivalent `tasks.md` dependency and ownership rules.

### 2. Testability and Edge Cases Reviewer
- Inspects user stories for unambiguous, verifiable acceptance criteria.
- Checks coverage of failure modes, network timeouts, edge cases, and unexpected inputs.
- Maps every user story to at least one ticket and checks that each ticket's acceptance criteria can be observed at the spec's agreed test seams, including relevant failure cases.
- Verifies that linked interface contracts have implementation and verification coverage in tickets; legacy features retain matching tasks in `tasks.md`.

Use the [Planning Review Workflow](../docs/agents/planning-review.md) for report templates, format checks, and substantive review requirements.

---

## Commands and Automation

For current command syntax, result interpretation, and planning gate evidence, see the [Planning Review Workflow](../docs/agents/planning-review.md).
