# Spec: Architecture deepening

## Problem Statement

Changing a recovery rule means finding copies in validation, replay and a second implementation in the test fake. Six admission roles repeat checks that must stay consistent. Other callers bypass the interface altogether: tests construct state files, runtime takes storage locks and evaluation reconstructs guarantees that product callers need. Removing repeated lines alone would leave callers responsible for the storage format and the order of checks.

## Solution

Give each decision one owner. Callers request an operation and receive a checked result or the existing refusal. They need not know record names, lock order or how to assemble authority. Preserve public contracts and durable identities. Name modules after the behavior they own.

## User Stories

1. As a recovery maintainer, I want outcome and reconciliation checks to use the same trusted context so that a confirmation recorded before a crash is interpreted consistently.
2. As a recovery maintainer, I want replay and recovery lookups to apply that rule so that replay cannot invent a dispatch or repeat an effect.
3. As a contributor, I want lint to reject new numbered paths so that existing exceptions shrink without a mass rename.
4. As an operator, I want every admission to check the current owner and role so that evidence for one operation cannot authorize another.
5. As a test author, I want to seed state and observe transitions through the port so that a storage change does not break my fixtures.
6. As an approval operator, I want control updates to respect task serialization so that a stale update cannot overwrite a newer decision.
7. As a runtime maintainer, I want task and checkpoint access through the port so that I need not open internal stores or reconstruct paths.
8. As a workspace operator, I want lifecycle operations bound to the intended host and workspace so that recovery refuses unrelated evidence.
9. As a recovery operator, I want one locked owner chain per task so that competing successors cannot both take ownership.
10. As a maintainer, I want lint to catch new storage bypasses so that the port remains the public interface after migration.
11. As an approval test author, I want memory and file adapters to exercise the same transitions so that the fake cannot silently accept a rejected operation.
12. As a question caller, I want checked answers, absence evidence and budget outcomes so that I get the same guarantees outside evaluation.
13. As a Workspace UI user, I want client and server routing to agree so that a request reaches exactly its intended local or proxy handler.

## Implementation Decisions

- **Trusted context (1-2).** Characterize the crash window first. The current validator accepts both `attempting` and `dispatched` here; a passing characterization is expected, not proof of a live defect. Derive status from the matching stored claim and confirmed dispatch evidence, never an unbound attempt. Preserve existing eligibility and terminal refusals. Consolidate outcome and reconciliation first, including use by the memory fake, then replay-tail, patch recovery and lookup checks. Restrict hand-built `currentClaimStatus` object properties with scoped `no-restricted-syntax` in the migrated store and fake, except the trusted-context module. Leave unrelated foundation contracts alone.
- **Naming (3).** Use glossary concepts or owned behavior. Check new repository file and directory names for `uc0N` (one decimal digit, case insensitive), and file stems for a trailing `-v0N` outside versioned `vNN/` contract folders. The exception applies only to the version suffix. Use existing ESLint configuration without dependencies, including paths not parsed as TypeScript. Compare normalized repository-relative exceptions with the base: reject additions, substitutions and stale entries. Retire exceptions as paths are touched. New and moved files here use unversioned behavior names. Preserve exported `V02` symbols, persisted identifiers and wire routes.
- **Admission (4).** Select coder, reviewer, patch, verify, command or consequential by role. Share applicable owner check and drift recheck, epoch, plan binding, policy facts, receipt and budget references. Retain private role-specific node, purpose, context digest and reviewer iteration checks. Never accept caller-supplied authority or silently default an unknown role. Preserve each role's requirements rather than applying a union of privileges.
- **State port (5-7, 10).** Separate claim lifecycle, settlement/replay, authority and verification, and storage format/locking behind one port. Provide a test-only seed entry for valid, interrupted and malformed records, not a runtime write escape hatch. Migrate fixtures and consumers in green batches before closing deep imports outside `src/persistence/adapters` with `no-restricted-imports`. Keep the public entry available. Route approval control updates through the same storage owner; trace existing lock ownership first. A race in the synchronous approval write is a hypothesis, not an observed failure. Preserve serialization without recursive locking, file compatibility, atomicity and existing errors.
- **Workspace persistence (8-9).** Use the storage interface, not a generic path accessor. A lifecycle journal opened with store, host and binding owns paths, seal/open, digest and binding checks across provisioning, activity and recovery. A task-keyed owner store owns locking, initial publication, chain resolution and recovered successor installation. Runtime supplies identifiers and expected executor, not paths or locks. Preserve missing-record semantics and reject corrupted, mismatched or stale evidence before mutation.
- **Memory (11).** Substitute record storage only under shared port logic. Preserve approval mock behavior and isolate fixtures per instance. Never use memory parity as restart evidence.
- **Questions (12).** The session owns retrieval control, cancellation, answer validation, absence query and digest verification, and budget verdicts. Preserve accounting exactly once and typed stop outcomes. Evaluation consumes checked results and retains case grading, gold data and independent scoring under ADR-0008. No target execution or new provider access.
- **UI routing (13).** Share route descriptions across the existing client and server and make one router select local versus proxy. Preserve method, path, authentication, refusal and response behavior, including review and recovery routes. Never fall through to a different handler after refusal.

## Testing Decisions

Characterize externally observable outcomes before moving behavior. Compare returned values, refusals, persisted effects and call counts, not helper order or private filenames.

- Exercise public port methods and `state-port-v02-parity` against both adapters. Include confirmation before status persistence, missing or mismatched evidence, duplicate settlement, interrupted replay and rejected stale writes. Reopen file-backed state and retain process-restart coverage under ADR-0007.
- Use `pnpm run lint` on isolated good and bad paths, exception additions and removals, permitted port imports, forbidden deep imports and hand-built contexts. Check diagnostics and exit status. Lint cannot prove runtime parity.
- At `real-tier-admissions`, exercise each role, swapped evidence, owner drift, wrong epoch or plan, and role-specific limits. Assert no dispatch or usable receipt on refusal. Reuse real-tier admission fixtures.
- Exercise journal and owner operations with temporary stores and controlled hosts: round trips, wrong binding, altered digest, stale executor, broken chain and competing successors. Rejections leave prior authority intact. No live Docker claim follows.
- Extend question-session tests with valid answers, tampered absence queries, exhausted budgets and cancellation. Compare product and evaluation outcomes and unchanged fixture grades; controlled cases do not measure answer quality.
- Extend Workspace UI routing and boundary tests with local and proxy requests, unknown routes, unsupported methods and denied requests. Check destination and zero unintended forwards, not rendered appearance.

## Out of Scope

No new persisted format, mass rename, Claim glossary entry, retirement of v01 or exported `V02` rename. Exclude console, evaluation-profile and question-service admissions, typed-client conversion, a UI build step, grading changes and live acceptance.

## Further Notes

The December 12 review used `809754e3`; the planning baseline is `53a1fd9a`. Recheck provisioning and UI callers against that newer baseline. Preferred order is not a dependency. See [authorization](contracts/decisions.md).
