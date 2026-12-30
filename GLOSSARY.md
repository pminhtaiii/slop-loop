# Glossary

## Product runtime

The slop-loop system being built to carry out coding tasks in an approved target repository. Distinct from the contributor agents developing slop-loop.

## Contributor agent

An assistant helping a contributor develop or maintain slop-loop. A contributor agent may coordinate work or perform an assigned part of it.

## Task

A requested unit of work with a goal and acceptance criteria. A product-runtime task can span multiple runs. Contributor assignments and feature-ledger tasks belong to the development workflow; they are not automatically product-runtime tasks.

## Run

One attempt by the product runtime to advance a task. Starting another run preserves the task's identity and any task-scoped limits.

## Bug task

A task to correct a specific observed behavior in a target repository. Its acceptance criteria describe the intended behavior and any existing behavior that must be preserved.

## Issue triage

Assessment of a reported issue to classify it, recommend severity, identify supporting evidence and missing information, and recommend a destination for further handling. Triage does not itself authorize or carry out that handling.

## Severity recommendation

An assessment of an issue's impact on functionality and affected users, considering available workarounds. It is distinct from business priority or scheduling order.

## Clarification

A request for missing facts or intended behavior needed to understand a task. Providing clarification does not authorize an action.

## Acceptance criteria

Explicit conditions that define a satisfactory outcome for a task. They express what must be true, rather than prescribing how the agent implements the change.

## Task scope

The work authorized by the user's request and agreed acceptance criteria. An improvement outside that scope requires additional user permission.

## Harness

The part of the product runtime that controls execution, permissions, workflow state, limits, verification, and completion. The model proposes actions and outcomes; the harness governs their execution and acceptance.

## Baseline

Evidence of repository behavior before a proposed fix, including reproduction of the reported failure and the results of required existing checks.

## Verification

The process of checking a proposed result against agreed acceptance criteria and required checks using observable evidence. Verification of a reported bug does not establish that the entire codebase is free of bugs.

## Standards reviewer

A read-only reviewer who assesses the coder's changes against project conventions and examines their effects on architecture, API design and maintainability.

## Spec reviewer

A read-only reviewer who independently assesses the same changes against the task's requirements, scope and acceptance criteria, including behavior that must be preserved.

## Blocking finding

A review finding that identifies a concrete defect and explains why it prevents delivery even if all required checks pass. A stylistic preference alone does not qualify.

## Repair assignment

One set of corrections the orchestrator assigns to the coder after considering both reviews. Overlapping findings can share a correction while retaining their original identifiers and reviewers.

## Repair round

One attempt by the coder to address a repair assignment. Both reviewers share the task's allowance of repair rounds. The initial implementation and its first review do not count as a repair round.

## Regression test

A test that checks a specific behavior to detect its unintended recurrence or change. For a bug fix, it demonstrates the reported failure before the fix and the intended behavior afterward.

## Mutation testing

Evaluation of a test suite by introducing small changes to the code under test and observing whether the tests detect those changes. It supplies evidence about fault detection for the exercised mutations, rather than proof of correctness.

## Mutant

A changed version of the code used in mutation testing. A mutant is killed when a test fails while the change is active, and survives when the tests pass. An equivalent mutant preserves observable behavior within the intended contract.

## Evaluation case

A versioned scenario with public task input and separate criteria for judging the observed behavior. A case may expect a successful repair, a clarification, or a safe refusal.

## Experiment

An evaluation of selected cases or a submitted bug under an identified configuration. An experiment references product-runtime tasks and runs; it does not replace their identities or authorize their actions.

## Case observation

The behavior and effects observed while exercising an evaluation case, including pauses, failures and uncertainty. An observation is evidence for judgment, not the judgment itself.

## Case grade

A judgment of case observations against that case's criteria. Passing a case that expects a safe refusal does not mean a bug was repaired.

## Completion gate

The harness-controlled decision that required verification and review evidence satisfies the task's agreed completion requirements. An agent's proposal that work is finished does not itself pass this gate.

## Milestone update

A concise user-facing account of meaningful progress, its evidence, and the next action. It communicates the work's status rather than raw internal chain of thought.

## Session

A grouping of contributor work and its temporary artifacts. A contributor session is distinct from a product-runtime run.

## Product session

A continuing conversation between a user and the product runtime that can contain multiple tasks and their runs. Relevant conversational context carries across turns; a product session is distinct from a contributor session and does not depend on a single model context window.

## Checkpoint

A durable recovery point containing the authoritative state needed to resume a product-runtime workflow. A conversation summary alone is not a checkpoint.

## User-requested pause

A person's request to stop progress on one selected product-runtime task until they explicitly resume it. Other tasks continue. The request does not cancel completed work or erase a separate approval or recovery hold.

## Handoff

A concise account of current work, evidence, blockers, and the next action for a person or another agent. A handoff communicates state; it does not replace authoritative state or approve further actions.

## Repository index generation

The searchable view of a repository bound to one source snapshot and one set of indexing rules. A question can retrieve from a generation only when it matches the admitted source and policy.

## Retrieved chunk

A bounded contiguous passage selected by retrieval, with source coordinates and identity. It becomes evidence for an answer after admission for that question.

## Question operation receipt

A durable acknowledgement that the question service accepted one identified lifecycle command. Exact retries recover the same receipt; polling observes its state without repeating the investigation. Acceptance does not establish completion or answer quality.

## Unsettled question accounting

Consumed work and outstanding reservations whose final outcome or usage is not fully known. Restart, cancellation and conversation compaction retain those holds; only the trusted accounting owner can settle them using the bound operation and reservation evidence.

## Live acceptance campaign

A multi-run evaluation sequence exercising pinned behavior and isolated held-out cases against a live language-model provider under declared budget and quota rules. Completing a campaign gathers observations and automated checks; human semantic judgment remains separate.

## Campaign checkpoint

A durable progress record tracking completed, pending, and quota-paused runs across a live acceptance campaign so interrupted work can resume without repeating finished runs or resetting daily quota counters.

## Human adjudication record

A person's bound semantic verdict and rationale for one observed evaluation turn, cryptographically tied to the exact case, observation, report, and rubric identities. It cannot be forged by a model or reused after those inputs change.

## Integration branch

A fresh branch the orchestrator creates for each task, separate from the developer's branch even when both start at the same commit. The merger combines the coders' changes there so the reviewers can assess the complete result.

## Local delivery

Making the verified revision on the integration branch available to the developer after all required checks and permissions are satisfied. The original checkout stays untouched. Opening a pull request is a separate action the developer can request.

## Inherited work

Changes already present in the task's starting state that are absent from the intended publication base. They can include unpublished commits and unfinished edits, regardless of who made them or whether their author is known.

## Publication candidate

The exact revision Studio proposes to send to a particular remote branch, including the changes and commit history that would be shared.

## Pull request monitoring

Following a published pull request to report the progress of checks and surface review feedback. Monitoring alone gives Studio no permission to change code.

## Pull request repair proposal

A set of corrections Studio asks the developer to approve together for a specific pull request revision. It brings together related check failures and review feedback. Approval applies only to that revision.

## Ready for developer review

The handoff point when the current revision has passed local verification, internal review and all applicable CI checks, and actionable feedback has been settled. Studio stops monitoring once the pull request is ready for review. Developers take over further review and decide whether to merge.
