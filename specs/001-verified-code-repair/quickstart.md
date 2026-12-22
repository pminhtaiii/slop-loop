# Quickstart Validation Guide: UC-03

Phase 1 provides the build toolchain and a LangGraph dependency smoke test. Phase 2 adds canonical contract validation and controlled test-only port mocks; it does not provide the UC-03 runtime runner. Current authorization and remaining scope gates are recorded in [decisions](contracts/decisions.md). This guide describes phase outputs; task progress does not confer permission.

## Build setup (available now)

Use Node.js 24 LTS and the pnpm version pinned in package.json. From repository root:

```powershell
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm run lint
pnpm run build
pnpm run test:runtime
node --test
```

The runtime smoke test checks the installed LangGraph integration, not a repaired repository. Runtime CI runs the build gates on Ubuntu and Windows. Current results are local-only at `docs/verification/2026-10-16-verified-code-repair-phase1.md`; earlier compiler/linter probes and initial npm results are retained in [initial Phase 1 verification](https://github.com/pminhtaiii/slop-loop/blob/ee5be9b147efb44511b8e65ece375fc904c5f062/docs/verification/2026-10-16-verified-code-repair-phase1.md).

## Current planning checks (available now)

After `pnpm run build`, run the canonical contract suite directly with `node --test dist/tests/runtime/contract/uc03.test.js`. `pnpm run validate:runtime` cleans compiled output and runs typecheck, lint, build and all compiled runtime tests. Contract and mock passes establish development conformance only; real execution remains gated at T024/T025/T028 and later acceptance tasks.

From repository root, run:

```powershell
$env:SPECIFY_FEATURE_DIRECTORY = (Resolve-Path specs/001-verified-code-repair).Path
& .specify/scripts/powershell/check-prerequisites.ps1 -Json -RequireTasks -IncludeTasks
node scripts/ci/check-context.mjs
node scripts/agents/agent-context.mjs handoff --tasks specs/001-verified-code-repair/tasks.md
```

Expected: Spec Kit resolves this feature and design documents, context links/facts pass, handoff reports the current task ledger. These checks do not establish product behavior. See checklists/planning-validation.md and docs/verification/2026-10-16-uc03-planning.md for checks actually run.

## Future prerequisites

T001 records shared-contract confirmation, constitution handling and alignment with accepted ADR-0004. T002 establishes the selected Node/pnpm/TypeScript/LangGraph/lint/test bootstrap. The user-approved amendment defers provider/model, supported execution hosts, Docker profile/image digest, artifact retention and every required finite production limit until before real execution; those choices are not supplied by bootstrap defaults. Use a prepared Python/pytest image; task containers cannot download missing dependencies. Supply trusted provider credentials only to host configuration, never to repo files/argv/child environment.

X04-STATE and X05-GATE deliveries must match contract v0.1 (or its explicitly agreed successor), with actual owner-ledger/revision/evidence links. Mock suites may run before they arrive; real execution cannot. T024/T025 gate real operations. Reviewer configuration is separate and read-only.

## Scoped T053-T056 local checks

T053-T056 are complete locally after combined verification at HEAD 8007bbbb09ca1b424a619b155507dcc80b68dd6c plus the ten inputs in `review-r3-snapshot.json`. Source and emitted fixture/conformance/CLI suites each pass 154/154 (121 fixture and 33 CLI); typecheck, focused lint and build pass. Independent Standards R3 and Spec R3 report no unresolved P0/P1/P2 findings and scope-limited convergence. Exact commands, exit statuses and hashes are retained locally under `.agent-work/2026-10-24/uc03-t052-t056/merger-r3/` and `reviews/`. Separate pinned neutral replays record assertion-only source/emitted failures, passing typecheck/build and byte-exact GREEN restoration; historical T053/T055 RED limitations remain explicit. T052 was already complete and preserved. T057 onward and T022 remain incomplete and unreleased by this run; real adapters, production configuration, actual containment/restart, full Phase 5 acceptance and Phase 6 remain gated. Contributor publication and full runtime/contributor/CI gates are separate.

```powershell
pnpm run typecheck
node --test tests/runtime/support/uc03/provider-mocks.test.ts tests/runtime/contract/uc03-port-conformance.test.ts tests/runtime/approvals/cli.test.ts
pnpm run build
node --test dist/tests/runtime/support/uc03/provider-mocks.test.js dist/tests/runtime/contract/uc03-port-conformance.test.js dist/tests/runtime/approvals/cli.test.js
```

## Local command interfaces and remaining gates

The local T026 adapter and T027 evaluation/comparison entry points exist after `pnpm run build`. T026's positive mock route passes; material-replan baseline/renewed approval, post-review accounting and subset-repair cumulative-diff gaps keep T026 unaccepted. The evaluator can write mock infrastructure reports; no configured case driver yields required not-run results and nonzero exit. Real mode currently refuses before dispatch. These commands do not establish accepted real execution:

```powershell
node dist/src/cli/uc03.js --task fixtures/uc03/success/task.json --config <trusted-config.json> --output <report.json>
node dist/eval/uc03/runner.js --suite uc03 --mode real --config <trusted-config.json> --output <run-a.json>
node dist/eval/uc03/runner.js --suite uc03 --mode real --config <trusted-config.json> --output <run-b.json>
node dist/eval/uc03/compare.js --baseline <run-a.json> --candidate <run-b.json> --output <comparison.json>
```

Replace angle-bracket arguments with local paths. Local development fixtures under `fixtures/` are local-only and not shipped in published repository tracking; task paths like `fixtures/uc03/success/task.json` are local development examples. T002 records the selected toolchain. The runner exits nonzero for a failed/error/not-run required case, missing limits or unavailable isolation, and refuses real mode until real composition is supplied. The mock-only isolated-grading seam binds a final snapshot, profile and executor to an independent admission; fake executor checks remain infrastructure evidence, C17 remains not-run, and isRealVerified remains false. No checkpoint is automatically approved. Real evaluation still needs explicit human/test-driver decisions through the real UC-05 gate and the accepted T024 isolation profile.

## Expected validation sequence

1. Run contract/unit suites with T004 mocks; assert CAS, reservations, rejected/stale approvals, incomplete results and stale-evidence invalidation. These are development results only.
2. Run C06–C11 isolated security probes first. Build a protected-content-excluded command view with permitted source/tests byte-identical to the current canonical workspace; mount it read-only and permit writes only to scratch. Malicious pytest must fail to read excluded secrets or change source/tests; required files containing embedded secrets refuse execution instead of being silently rewritten. Confirm outside sentinels unchanged, network denied, provider marker absent and no Docker/grading/agent mounts; missing configuration refuses before execution.
3. Submit C01 through real composition: persist failing baseline, present diagnosis/plan, supply explicit approval via UC-05, apply minimal patch, run focused `python -m pytest <focused-test>` and required existing `python -m pytest` checks under the isolated RepositoryPort, obtain separate current-state review and inspect final diff/evidence report. These pytest commands run in the task workspace through the gate, never directly on host.
4. Run C03–C05/C12/C14 failure/repair/review fixtures. Check failure evidence reaches repair, previously passing tests stay protected, fourth replan and exhausted allowances stop. Withhold/reject a plan and verify no production edit occurs.
5. Run C13/C15 with real process kill/restart at each specified boundary, including coder/reviewer provider calls after durable token/cost reservation, after dispatch and before usage settlement. Missing/exhausted allowance must produce zero provider requests; interrupted requests retain their charge until reconciled, with no automatic replay. Restore the same workspace/task and revalidate repository/policy; verify retained reservations and exactly one effect after reconciliation. Same-process simulation cannot satisfy this check.
6. Run all C01–C17 twice and compare structured case outcomes/metrics. Any required not-run/failure/error remains explicit and prevents verified completion. Inspect sanitized live activity and final report, plus host-private independent grading evidence.

Record exact commands, exit codes, runtime/fixture/config/image digests, external adapter revisions and evidence references. See [acceptance contract](contracts/acceptance.md) for case assertions and [interfaces](contracts/interfaces.md) for ports/mocks. Mock success, contributor tests or a merged PR alone never establish UC-03 acceptance.


## Scoped supplied-task intake and receiver evidence — 2026-10-28

Authorization: [decisions](contracts/decisions.md). Contract: [uc01-uc03-receiver-v1](contracts/uc01-receiver.md), delivered by [input.ts](../../src/uc03/input.ts). Base: bc725b08bfd1256cde30ebb478774e4470f8ec39. Canonical BugTask/UC-01 validators are reused. This is pure intake and actual local receiver compatibility; upstream assessment provenance remains mock.

| Obligation | Observed scoped evidence |
|---|---|
| T011 / C01,C02,C16 | Three complete/missing/ambiguous-input assertions failed against runnable neutral intake in source/emitted tests; typecheck/build passed. Existing investigation/verification implementations and regressions were preserved. |
| T012 direct intake | Source/emitted 25/25 pass: explicit caller task, missing fields, ambiguity, no invented limits/checks/criteria, detached output and bounded safe diagnostics. |
| T013 / C21 / X-RECEIVER | Source/emitted 14/14 exercise actual IssueAssessor → receiver: complete/missing caller details, unresolved questions, configured IDs, provenance, version/configuration validation and stale identity/snapshot binding, without dispatch. |
| Data-only refusal | Proxy probe was RED (accepted input, three traps), then GREEN (refusal, zero traps). Accessors, prototypes, cycles, sparse arrays and depth/value/byte limits are refused. |
| Integrated regression | Source/emitted selected suites each pass 587/587, no skips/failures. Investigation/verification sources remain byte-identical to base. |
| Local quality | Direct compiler typecheck/build and focused six-file ESLint pass. Missing declared lint dependencies restored with frozen-lockfile installation; no manifest/lock changes. Full publication gates and current-head public CI remain separate checks. |

Commands exercised (exit 0 except intended RED checkpoints):

~~~powershell
node node_modules/typescript/bin/tsc --noEmit
node node_modules/typescript/bin/tsc
node --test tests/runtime/unit/uc03-success.test.ts tests/runtime/uc01/receiver.test.ts
node --test dist/tests/runtime/unit/uc03-success.test.js dist/tests/runtime/uc01/receiver.test.js
node --test tests/runtime/uc01/*.test.ts tests/runtime/unit/uc03-success.test.ts tests/runtime/unit/uc03-investigation.test.ts tests/runtime/unit/uc03-verification.test.ts tests/runtime/unit/telemetry.test.ts tests/runtime/unit/uc03-report.test.ts
~~~

The last command also passed with emitted counterparts. Local ignored evidence is retained in `.agent-work/2026-10-28/uc03-triage-receiver/`: neutral snapshot/RED logs, GREEN logs, mechanical acceptance/hashes and independent review reports. Tracked tests plus the published revision are reproducible; ignored files are not CI prerequisites. Intake grants neither baseline evidence nor action/plan approval. Real providers/adapters, UC-04/UC-05, actual containment/restart, automatic repair/dispatch and broader UC-03 acceptance remain outside this slice.

## Trusted operator host bootstrap (operator-only)

The real-tier workspace host needs a genuine private provisioning capability, which only the trusted operator bootstrap creates. This section describes the flow; it changes no T031/T032 status and does not release a real run.

1. Write an operator-only config JSON outside the repository, with exactly these fields (a `WorkspaceProvisionerConfig`; all paths absolute and normalized, `authorityRoot` a new directory whose parent is private and not inside a repository):

~~~json
{
  "authorityRoot": "<new private directory for original custody>",
  "selectedStore": "<the campaign state root>/store",
  "namespace": "<3-32 chars, [a-z][a-z0-9-]>",
  "outerEndpoint": "unix:///<outer docker socket> or npipe:////./pipe/<name>",
  "endpoint": "tcp://127.0.0.1:<port>",
  "provisioningImage": "<repo>@sha256:<64 hex>",
  "preparedImage": "sha256:<64 hex>",
  "preparedArchive": "<prepared task image tar>",
  "opensslExecutable": "<absolute openssl path>",
  "limits": { "memoryBytes": "<positive integer>", "cpus": "<positive number ≤ 64>", "pids": "<positive integer>" }
}
~~~

2. `node --experimental-strip-types src/cli/real-tier-host-bootstrap.ts provision <config>` makes the single authorized provisioning attempt. It prints only `{"workspaceLifecycle": {...}}` (endpoint, daemonIdentity, namespace, selectedStore, provisioningReference, tls file paths, provisioning endpoint and container id), never key material. Any refusal prints `HOST_BOOTSTRAP_REFUSED <code>` and exits 2; a repeat or concurrent `provision` for the same `authorityRoot` is refused (`already-attempted`) before any call, via an exclusive `<authorityRoot>.attempt` marker that is never removed, and an unknown result is never retried or cleaned up. `status <config>` loads the existing issuance in a fresh process and prints the same section, or refuses; it never initializes records or adopts a daemon.
3. Put the printed section into the campaign profile as `workspaceLifecycle`. Its `selectedStore` must equal `<profile stateRoot>/store`, and it grants nothing without the capability.
4. Run the real campaign entry with `UC03_REAL_TIER_HOST_OPERATOR=<config path>` in the operator environment. The trusted entry loads the capability once (`loadWorkspaceProvisioning`) and passes it as `workspaceProvisioning` to every assembly. A profile cannot carry or name this path; if the variable is absent or the config or load refuses, the entry prints `HOST_OPERATOR_REFUSED <code>` and the assembly keeps its existing refusal (`host-unconfigured` or `trusted-provisioning-required`) with no Docker effect.

Controlled tests (`tests/runtime/integration/real-tier-host-bootstrap.test.ts`) establish only this local flow with a synthetic transport.

Sequential cases on one provisioned store (controlled evidence only): with a capability, the campaign runners and collectors resolve every case assembly through `tests/runtime/support/uc03/original-case-store.ts`, and one campaign process runs all of its cases one at a time on the capability's single selected store. The campaign's own state root (the runner's `stateRoot` option, else the profile `stateRoot`) must equal `dirname(<selectedStore>)`, otherwise the campaign refuses with `workspace-original-store-required` before any case or recovery lookup, so execution and `resume` share one root. Each case builds its own assembly at that root, and that fresh store must resolve to the selected store, or the case is recorded `not-run` with `workspace-original-store-required` and holds nothing. Each case keeps its own task, run and workspace identity, its own initial workspace-owner reservation and its own W1 binding. The store admits one case in flight: until that case is released, any other assembly request is recorded `not-run` with `workspace-original-case-held`, builds no assembly, calls no provider and touches no Docker. A stage that awaits each case before requesting the next retires the previous case on the next request, and a collector such as C11 releases an idle case explicitly and re-enters it only while no other case holds the store. The slot is keyed by the verified original-store path within one process, so a reloaded issuance of the same capability shares it; it is not a persistent cross-process limit, and cross-process sharing stays unsupported. A task identity is never reused: a later assembly on an identity the store has already reserved is refused by the source owners (`workspace-reattachment-required`), not reattached, so a case that binds a fixture another case already used (the C10 witness binds the `C01` fixture) records that binding refusal as `not-run`. Without a capability the per-case roots and records are unchanged. `tests/runtime/integration/uc03-original-case-store.test.ts` and `tests/runtime/integration/repair-original-case-store-campaign.test.ts` establish only this local rule with a synthetic transport; no real campaign or provisioning attempt has been made.
