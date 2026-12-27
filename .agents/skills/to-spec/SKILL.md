---
name: to-spec
description: Turn the current conversation into a repository spec, with user-agreed test seams.
disable-model-invocation: true
metadata:
  source: https://github.com/mattpocock/skills/tree/3e16bfae
  upstream-commit: 3e16bfae
  local-adaptation: repository-file-spec
---

# To Spec

Synthesize the current conversation and codebase understanding into `specs/<feature>/spec.md`. Use the established feature folder, or agree a feature slug with the user when none exists. Keep questions focused on missing decisions and the test-seam check below.

Repository files are the source of truth. Read [planning workflow](../../../context/planning.md) for applicable authorization and review gates. Keep authorization in `contracts/decisions.md`; writing a spec does not release implementation. Features 001-009 retain their existing Spec Kit workflow.

## Process

1. Explore the repo to understand the current state of the codebase, if you haven't already. Use the project's domain glossary vocabulary throughout the spec, and respect any ADRs in the area you're touching.

2. Sketch out the seams at which you're going to test the feature. Existing seams should be preferred to new ones. Use the highest seam possible. If new seams are needed, propose them at the highest point you can. The fewer seams across the codebase, the better - the ideal number is one.

Check with the user that these seams match their expectations before writing the spec. Reuse an explicit seam agreement already in the conversation; otherwise present the seams with what each catches and misses, and wait for agreement.

3. Write `specs/<feature>/spec.md` using the template below. Keep research, data-model and contract notes optional: when a decision needs supporting detail, write or reuse the relevant note and link it from the owning section of the spec with a relative Markdown link. Keep decisions readable in the spec itself.

4. Report the spec path, linked supporting notes and unresolved decisions. If the user asked to create or publish GitHub issues, carry that request into `/to-tickets` step 4 and continue in the same run once scope and test seams are settled. Do not stop at the spec. GitHub issue publication on origin only follows the two-reviewer planning gate and `/to-tickets` step 6. See [issue tracker guidance](../../../docs/agents/issue-tracker.md).

<spec-template>

## Problem Statement

The problem that the user is facing, from the user's perspective.

## Solution

The solution to the problem, from the user's perspective.

## User Stories

A LONG, numbered list of user stories. Each user story should be in the format of:

1. As an <actor>, I want a <feature>, so that <benefit>

<user-story-example>
1. As a mobile bank customer, I want to see balance on my accounts, so that I can make better informed decisions about my spending
</user-story-example>

This list of user stories should be extremely extensive and cover all aspects of the feature.

## Implementation Decisions

A list of implementation decisions that were made. This can include:

- The modules that will be built/modified
- The interfaces of those modules that will be modified
- Technical clarifications from the developer
- Architectural decisions
- Schema changes
- API contracts
- Specific interactions

Describe behavior and interfaces rather than prescribing implementation file paths. Repository artifact paths and links to supporting notes belong here.

Exception: if a prototype produced a snippet that encodes a decision more precisely than prose can (state machine, reducer, schema, type shape), inline it within the relevant decision and note briefly that it came from a prototype. Trim to the decision-rich parts, not a working demo, just the important bits.

## Testing Decisions

A list of testing decisions that were made. Include:

- A description of what makes a good test (only test external behavior, not implementation details)
- Which modules will be tested
- Prior art for the tests (i.e. similar types of tests in the codebase)

## Out of Scope

A description of the things that are out of scope for this spec.

## Further Notes

Any further notes about the feature.

</spec-template>
