# Contract: uc03-real-tier/1 — real-tier prerequisites before T011

Status: planning contract, 2026-11-14 (Asia/Saigon). Authority is the "Real-tier prerequisite release — 2026-11-14" entry in [decisions](decisions.md) (`decisions.md:95-104`): planning is released now; implementation of T040–T060 follows only after automated validation and both independent planning lanes pass. This contract supplements [host-composition](host-composition.md) (`uc03-host-composition/2`) and [integration](integration.md) (`runtime-evaluation/1`); it changes no canonical v0.1/v0.2 signature and no T001–T039 text. Amended the same day by the "Real-tier operator decisions — 2026-11-14" entry (`decisions.md:106-109`): no economic cap, pricing left as an unverified placeholder, a self-hosted endpoint pinned by the operator, and worker-built owner code counting toward X04-STATE/X05-GATE for these runs.

**Provenance, restated exactly.** The UC-04 and UC-05 implementations planned here are built by the coordinator's workers under one user's delegated direction. They are **not** Thanh Tan's or Trong Tan's deliveries or signatures; G-OWNERS stays single-attested (`decisions.md:61`, `:104`). A real-ready readiness result built from them is a prerequisite, never G-OWNERS evidence.

## (a) Gap inventory with evidence

Inspected at HEAD `c1eba127` (source reading only; no test, container or provider was run for this inventory).

| Surface | State | Evidence | Planned task |
|---|---|---|---|
| Real-tier assembly gate | **Exists** | `prepareUC03Host` refuses any `mock` component (`src/runtime/uc03-host-bootstrap.ts:88-89,131-137`); all 12 components are required (`src/uc03/graph-types-v02.ts:109-123,140-152`) | T050 builds the task-independent inputs; T061 binds them per task |
| DeepSeek transport | **Exists** (controlled-tested only) | Hard-coded `PINNED_ENDPOINT = https://api.deepseek.com/anthropic/v1/messages`, and `assertPinnedEndpoint` refuses any other URL (`src/foundation/deepseek-transport.ts:56,89-93`), so the user's self-hosted endpoint cannot be reached today. Pre-dispatch `denied` outcome (`:277-278`); `x-api-key` header (`:288`). The credential is an option, and nothing reads the environment (`grep process.env src eval` → no hits) | T047 (profile/credential), T049 (operator-pinned endpoint, runaway stop) |
| Model provenance | **Exists** | `derivedModelProvenance` is `real` only for the branded transport (`src/foundation/model-v02.ts:145-147`) | — |
| Reviewer ingress | **Exists** | `createRuntimeReviewer` requires a real `HostModelPortV02` (`src/foundation/reviewer.ts:61,250`) | — |
| Docker controller | **Exists** (controlled-tested only) | `--network=none --read-only --cap-drop=ALL`, memory/cpu/pids flags (`src/foundation/docker-controller-argv.ts:88-110`); image referenced as `${image}@${imageDigest}` (`:109`) | T048 |
| Docker spawn environment | **Gap** | `spawn(command, args, { shell:false, … })` passes no `env`, so the Docker CLI inherits the whole host environment including `ANTHROPIC_API_KEY` (`src/foundation/docker-spawn.ts:37`); `context/runtime_policy.md:13` forbids wholesale inheritance | T048 |
| Runtime image | **Controlled-only** | `docker/uc03/Dockerfile` uses an unpinned `python:3.12-alpine` tag; `docker/uc03/profile.json` pins a digest of unknown origin, consumed by the unrun probe `tests/runtime/security/uc03-real-containment-probe.ts:16-19` | T048, T051 |
| Operator profile and usage limits | **Controlled-only** | `EvaluationProfile` carries `credentialRef`, pricing numerators and `spendPolicy: 'derived-exposure'` (`src/runtime/evaluation-profile-types.ts:17-60`); `deriveExposureCeiling` gives a derived per-run figure (`src/runtime/evaluation-profile-exposure.ts:15-46`). There is no operator loader, and no per-run token/call stop outside UC-04 task accounting | T047, T049 |
| UC-04 task/control/journal store | **Exists as candidate** | `DurableStatePortV02` is file-backed, defaults to `real` provenance and implements the ten required state methods (`src/persistence/adapters/state-port-v02.ts:56-160`); it is not a pinned owner delivery (`host-composition.md:62`) | T040, T043 extend it |
| UC-04 read-fencing protocol | **Missing** | `createGuardedReadCapability` requires an owner `observeReadControl`/`fenceReadControl` (`src/foundation/guarded-read-capability.ts:43-46,117`); no implementer in `src` | T040 |
| UC-04 exact-operation uncertainty lookup | **Missing** | replan `uncertain` returns `operationRef` and stops (`src/uc03/replan.ts:271`); no owner lookup exists | T040 |
| UC-04 baseline evidence store | **Missing** | the T023 adapter consumes an `OwnerBaselineEvidenceDelivery` (`src/runtime/baseline-evidence-adapter.ts:31-36`); no `persist`/`load` implementer in `src` | T041 |
| UC-04 approval store interop | **Defective** | UC05-STORE-RECEIPTS and UC05-STORE-MAPPING (`specs/003-uc05-human-approval/contracts/decisions.md:154-157`); `default-repo`/`default-ws` seed (`src/persistence/adapters/approval-types.ts:110-111`) | T042 |
| UC-04 authority publication / recovery admission | **Missing** | UC-05 calls `journal.publishAuthority` and `recovery.loadAdmission` (`src/approvals/control-v02.ts:33-40`, `src/approvals/recovery-v02.ts:63-67`); `DurableStatePortV02` has neither (`state-port-v02.ts:84-160`) | T043 |
| UC-04 material replan transaction | **Missing** | interface only (`src/uc03/graph-types-v02.ts:99-102`); sole consumer `src/uc03/replan.ts:250` | T044 |
| UC-05 policy/decision/presentation | **Exists** | `createApprovalService` with `show`/`decide`/`control` (`src/approvals/service-v02.ts:73`, `src/approvals/service-data.ts:67-75`) | reused |
| UC-05 real control/continuation | **Mock-only** | `publishAuthorityV02` returns `paused` unless the journal says `mock` (`src/approvals/control-v02.ts:188`); recovery the same (`src/approvals/recovery-v02.ts:67-73`) | T045 |
| Production `ConsoleApprovalPort` | **Missing** | interface only (`src/runtime/console-server.ts:33-36`); every implementer is test-supplied (`quickstart.md:93`) | T046 |
| Production assembly module | **Missing** | the CLI imports an operator `createHostAssembly()` factory (`src/cli/evaluate.ts:64-66,230-255`); none exists in `src` | T050 |
| Production task binding | **Missing** | `createHostAssembly()` takes no arguments (`src/cli/evaluate.ts:239`), yet `UC03GraphConfigV02` requires a task-bound `trustedExpectedContext` (`src/uc03/graph-types-v02.ts:190`, `src/uc03/graph-validation.ts:116-129`), and four producers are bound to one task when constructed (`src/foundation/guarded-read-capability.ts:106-107`, `src/runtime/trusted-host-snapshot.ts:44-53`, `src/runtime/host-action-context.ts:48-56`, `src/foundation/repository-types.ts:190-217`). No production path seeds a task (`src/runtime/evaluation-graph.ts:256-260`; the only seeders are `tests/runtime/support/uc03/graph-fixtures.ts:18-63`), and `prepareUC03Host` returns its ports unchanged (`src/runtime/uc03-host-bootstrap.ts:143`) | T061 |
| Host producers (guarded read, snapshot, action context, baseline adapter, diff, retained source) | **Exist** (T021–T025, T032, T033) | `src/foundation/guarded-read-capability.ts`, `src/runtime/trusted-host-snapshot.ts`, `src/runtime/host-action-context.ts:100,194`, `src/runtime/baseline-evidence-adapter.ts`, `src/foundation/repository-diff.ts`, `src/runtime/repository-baseline-source.ts` | consumed by T050; the four task-bound producers by T061 |
| UC-03 T026/T066 recorded gaps | **Open** | `specs/001-verified-code-repair/tasks.md:197` (replan baseline/renewed approval, STD-R3-002, SPEC-R3-001), `:527` (SPEC-R1-003 and listed Section 10 gaps) | T053 |

## (b) Production UC-04 implementations

All four honour the T019-agreed surfaces (`decisions.md:13`, `host-composition.md:38-58`). They build on the existing durable store and lock (`src/persistence/store.ts`, `src/persistence/lock.ts`); no second engine, no in-memory fallback.

1. **Read fencing (T040).** `createStateReadFence(port: DurableStatePortV02, binding)` returns a `GuardedReadOwnerPort`. `observeReadControl` reads the persisted control head for the bound task/workspace/repository and returns `{controlVersion, mode, holdRef, fencingGeneration, policyDigest, readAllowed}`; `readAllowed` is true only for `runnable` with no hold. `fenceReadControl(observation)` re-reads the head under the task lock and returns a receipt only when every field still matches; any drift returns `null`. A pause or fence after observation therefore refuses the read (agreed "read fencing").
2. **Exact-operation lookup (T040), routed per effect class (T058).** Every uncertain outcome carries an `operationRef` with an owner prefix, and continuation resolves it only through that owner. No generic lookup guesses across stores.

   | Effect | operationRef producer and durable record | Lookup and outcomes | Consumer |
   |---|---|---|---|
   | Provider attempt | `uc04-journal:<claimId>`; UC-04 claim/attempt journal (`DurableStatePortV02.claim/beginAttempt`) | T040 `lookupOperation` under the journal rule below: `committed` for a recorded outcome or a bound settled reconciliation; `absent` only when the claim was closed unattempted; otherwise `unknown`. Nothing queries the provider, so a dispatched-but-unrecorded call stays `unknown` | T058 gate: `unknown` blocks the task permanently in this scope; a fresh task is the only path forward |
   | Patch attempt | `uc04-journal:<claimId>` for the repository attempt | Same T040 lookup. Repository reconciliation of an unrecorded patch is not implemented (`host-composition.md:64`), so it stays `unknown` | T058 gate: blocked; zero `applyPatch` replays |
   | Material replan | `uc04-journal:<operationId>` written by T044 in the same atomic journal write as the transition | T040 `lookupOperation`: `committed` (state and receipts) when the transition landed; otherwise `unknown`, including a lost replan write that left no record. Never `absent` | T058 gate: `unknown` blocks in this scope; `committed` goes to the existing replan consumer (`src/uc03/replan.ts:271`) |
   | Baseline write | `uc04-baseline:<sha256 of key and content digest>`, issued by T041 before the write | T041 `lookupWrite`: `committed` with the original acknowledgement when the final file exists with that content digest; `absent` when neither the final nor the temporary file exists; `unknown` otherwise (temporary file present, wrong digest, unreadable) | T058 gate, then the existing baseline adapter |

   **Journal rule** (every `uc04-journal:` ref). A ref with no journal record is `unknown`. `absent` applies only to a claim (provider attempt or repository patch/command) closed unattempted: closure refuses a claim with an attempt, so nothing was dispatched. A closed claim that still carries an attemptId is `unknown`. A settled claim is `committed` only when its `settlement {reconciliationId, receiptDigest}` binding names a valid committed reconciliation; a binding that names a missing or invalid reconciliation is `unknown`. A committed reconciliation without that binding on the claim is never `committed`.

   `lookupOperation` reads only the journal, `lookupWrite` reads only the evidence store, and neither writes or re-executes anything. A ref with an unknown prefix is `unknown`.
3. **Baseline evidence store (T041).** Implements `OwnerBaselineEvidenceDelivery` (`baseline-evidence-adapter.ts:31-36`) with `provenance: 'real'`. `persist` writes the canonical candidate and its digest atomically, keyed by `(taskId, workspaceId, repositoryId, evidenceId)`; it returns `durable` only after the atomic rename succeeds, `denied` for a conflicting ID with different content, and `uncertain({operationRef})` when the write outcome is unknown. `load` returns `found` with byte-identical content and acknowledgement, `missing`, or `uncertain`. `lookupWrite(operationRef)` resolves an uncertain write as routed in item 2, without rewriting. A rename that committed but lost its acknowledgement is reported `committed`, with the acknowledgement recomputed from the stored record.
4. **Approval store interop (T042).** Missing decision lookups return the consumer's `invalid/unknown-decision`; first request creation returns `pending` with the committed request-event ID; initial control takes the actual task repository/workspace mapping instead of the `default-repo/default-ws` seed. Durable-file semantics are unchanged; no compound-transaction claim.
5. **Authority publication and recovery admission (T043).** `DurableStatePortV02.publishAuthority(options)` persists an authority publication with monotonic generation and returns the receipt shape `control-v02.ts:18-25` validates; `loadAdmission(decisionId)` returns the persisted admission record recovery needs. Construction authenticity uses a dependency-neutral registry, `src/foundation/production-journal-registry.ts`, which imports nothing: a module-private `WeakSet` with `registerProductionJournal(port)` and `isProductionJournal(value)`. The `DurableStatePortV02` constructor registers itself when built with `provenance: 'real'`. That constructor is the only call site of `registerProductionJournal` in `src`, and a test enforces it. Approval code imports only the registry, never `src/persistence/`. The existing edge `state-port-v02-storage.ts:7` → `approvals/control-v02.ts` therefore gains no reverse edge, and the module graph stays acyclic (`context/code_standard.md:31`).
6. **Material replan transaction (T044).** `createMaterialReplanPort({ state, verifyDirection })` implements `MaterialReplanPortV02.accept` under the task lock: recompute the canonical candidate `FixPlan` digest before any mutation; check CAS on prior task/control versions, the expected prior/next count and a UC-05-verified current revise direction; then one atomic journal write records the allowance, the plan transition to renewed approval and invalidation of prior edit/decision/review authority. Same request replay → `already-accepted` with the identical committed state and receipts and no charge; same proposal ID with different content or digest → `denied`; the fourth material replan → `denied` before mutation; unknown write outcome → `uncertain({operationRef})`, resolvable only through `lookupOperation`.

## (c) Production UC-05 implementation

Reuse `src/approvals/` unchanged for policy, decision, presentation and history; do not duplicate them.

1. **Real control and continuation (T045).** Replace the `provenance === 'mock'` acceptance at `control-v02.ts:188` and `recovery-v02.ts:67-73` with: accept `mock` (unchanged, controlled), or `real` only when `isProductionJournal(journal)` (the neutral registry from §(b)5) is true and the required methods exist. An object that merely declares `provenance: 'real'` stays `paused`/`approval-recovery-unavailable`. Both files stay ≤ 20,000 bytes (`control-v02.ts` is 19,906 bytes today), so the shared acceptance predicate lives in a new `src/approvals/journal-acceptance-v02.ts`, whose only non-approval import is the registry.
2. **Current admission.** Continuation keeps re-observing and revalidating through the existing service (`service-v02.ts:83-112`); this contract adds no shortcut.
3. **Production `ConsoleApprovalPort` (T046).** `createConsoleApprovalPort(service: ApprovalService, resolveTask)` maps `presentation(experimentId)` to `service.show(taskId, currentDecisionId)` and `decide(input)` to `service.decide(input)` after validating the bound fields, returning `ConsoleOutcome`. It never records a decision the operator did not submit, and stale/duplicate decisions keep the service's own refusals.
4. **Policy profile.** The canonical `PolicyProfile.profileId` is the literal `'uc05-local-v1'` (`src/contracts/approvals/v01/types.ts:133-135`). The real-tier profile keeps that literal, which is a contract constraint, and distinguishes itself by `profileVersion: 'real-tier-2026-11-14'` and its own `policyIdentity`. Changing the literal needs a UC-05 contract amendment and is out of scope.

## (d) G-PROFILE operator profile

**Location.** Outside every checkout, so it can never be staged: `%USERPROFILE%\.slop-loop\uc03-real-tier\` (Windows) or `~/.slop-loop/uc03-real-tier/`. The loader (T047) refuses a profile, state root or artifact path that resolves inside the repository root. The environment variable `UC03_REAL_TIER_PROFILE` names the profile file, because the CLI calls `createHostAssembly()` with no arguments (`src/cli/evaluate.ts:237`).

**Credentials.** Read once from `process.env.ANTHROPIC_API_KEY` inside the assembly and passed only to `createDeepSeekTransport` (`deepseek-transport.ts:38-41`). The name is fixed, not configurable. The value is never logged, persisted, hashed into a digest, used as the `endpointDigest` key, written to a report, or passed to any child process (T048's spawn allowlist). An absent or empty variable makes readiness `unavailable` with reason `credential-missing`. Retained-evidence checks scan every retained file for the key's bytes and fail without printing it.

**Endpoint and model (operator-pinned).** The user serves the model from a self-hosted Anthropic-compatible endpoint, not `api.deepseek.com`. The assembly resolves exactly one endpoint and one model id, then freezes both for the process:

- **Endpoint.** The profile's `provider.endpoint` (an exact `<base>/messages` URL), or, when that is absent, `process.env.ANTHROPIC_BASE_URL` plus `/messages` (the variable holds a `http://<host>:<port>/v1`-shaped base). If both are set and differ, readiness refuses (`endpoint-ambiguous`). If neither is set, the current pinned `https://api.deepseek.com/anthropic/v1/messages` stays the default.
- **Validation** (T047 at load and T049 in the transport, both required). The value must be an absolute URL with no username, password, query or fragment, and its path must end in `/messages`. The protocol must be `https:`, or `http:` only when the profile sets `"allowInsecureHttp": true`; otherwise the profile refuses to load (`insecure-endpoint-unacknowledged`). The transport stores the normalized `href` at construction and compares it exactly before every `fetch`. No model-, task-, request- or browser-supplied URL is ever accepted, and redirects stay refused.
- **Model id.** The profile's `provider.model`, or else `process.env.ANTHROPIC_MODEL`; if both are set and differ, readiness refuses (`model-ambiguous`). The user's id is `po/deepseek-ai/deepseek-v4.1-flash-1017` (supplied by the user, as `decisions.md:108` anticipated; it supersedes the earlier `deepseek-flash` alias), and it already satisfies the host file's identifier rule (`src/cli/evaluate.ts:69`). Readiness pins it as `requestedModel` in `host.json`. The transport already records requested and returned identities (`deepseek-transport.ts:317`). The T054 conformance call requires the returned identity to equal the pinned id exactly and stops the campaign on mismatch; the coordinator then asks the user rather than accepting another string.
- **Re-pin (2026-11-20, decisions.md).** The pinned requested id is now `cmc/deepseek/deepseek-v4.1-flash`, and the conformance call requires the returned identity to equal exactly `deepseek/deepseek-v4.1-flash`, which the user accepted for that request. Where this section and the T028 row name `po/deepseek-ai/deepseek-v4.1-flash-1017`, that is the earlier pin.
- **Re-pin (2026-11-22, decisions.md).** The pinned requested id is now `nvidia/nemotron-3.5-lightning:free` on OpenRouter's Anthropic-compatible endpoint. The conformance call requires the returned identity to equal exactly `nvidia/nemotron-3.5-lightning:free`, which the user accepted. The 2026-11-20 pin above is superseded.
- **Re-pin (2026-11-23, decisions.md).** The 2026-11-20 pin is restored: the requested id is `cmc/deepseek/deepseek-v4.1-flash`, and the conformance call requires the returned identity to equal exactly `deepseek/deepseek-v4.1-flash`. The 2026-11-22 OpenRouter pin above is superseded.
- **Two pinning sites change** (T049). The transport's `assertPinnedEndpoint` (`deepseek-transport.ts:89-93`) and the profile's `endpointOf` (`src/runtime/evaluation-profile-primitives.ts:102-106`, today `https` on `api.deepseek.com` only) both accept the operator-pinned endpoint under the same rule, and both keep the current default.

**Cleartext risk.** A plain-`http` endpoint on a public address sends the `x-api-key` header, prompts (which contain repository excerpts) and responses unencrypted. Anyone on the path can read or alter them, and a captured key gives full use of the deployment. `allowInsecureHttp: true` is the operator's explicit acceptance of that risk. Neither the transport nor the profile can make an `http` hop safe. Recommendation: put TLS in front of the deployment, or tunnel it (`ssh -N -L 127.0.0.1:<local-port>:127.0.0.1:<port> <user>@<host>`) and point the profile at `http://127.0.0.1:<local-port>/v1/messages`, where the cleartext hop is loopback-only. Readiness output and evidence records state `transport: insecure-http-acknowledged` whenever the flag is in force.

**Privacy.** This repository is public. No tracked file (docs, tests, fixtures, snapshots, commit messages) may contain the real host, port or full URL. Docs use `http://<host>:<port>/v1`; tests use reserved documentation values such as `http://192.0.2.10:8080/v1` (RFC 5737) or `http://model.invalid:8080/v1`. Readiness output and retained evidence record only `endpointDigest` and the scheme. They never record the URL itself, so evidence copied into a ticket or PR leaks nothing.

- **Keyed digest.** An unkeyed hash of a host and port is easy to brute-force, so `endpointDigest` is HMAC-SHA256 of the normalized URL, keyed by `provider.endpointDigestKey`: 32 cryptographically random bytes as 64 lowercase hex characters, generated locally with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`, kept only in the out-of-repo profile, required for any non-default endpoint and never serialized, logged or used as digest input. The API credential is never the key. Only the public default `https://api.deepseek.com/anthropic/v1/messages` may use a plain SHA-256. A non-default endpoint without a valid key refuses (`endpoint-digest-key-missing`). The loader also refuses an obviously weak key (`endpoint-digest-key-weak`): fewer than 10 distinct hex characters, any single character in more than 25% of positions, or a string that repeats a pattern of period ≤ 8. Before each commit from a real-tier session, the coordinator runs the quiet staged-tree scanner (T057): `node dist/src/cli/real-tier-scan.js --staged`. Whenever the needle set changes and before every publication of real-tier evidence, it also runs `--all` (Tree). Before each push of a real-tier branch, it runs `--range <base>` (History). It never uses `git grep` with real values.

- **Needles.** Derived in memory from the endpoint T047 resolves (profile or environment, whichever is in force): the full URL, the base URL, `host:port`, the host alone, the scheme-less `host:port/<path>`, and the URL-encoded forms of each. Host matches need a non-host character on each side, so `192.0.2.7` does not match `192.0.2.70`. A loopback host (`127.0.0.1`, `localhost`, `::1`, as used by the SSH tunnel) yields no host-only needle, only the port and URL forms. A loopback endpoint hides the remote host, so the operator then also supplies the remote private endpoint in the profile's `privacy.additionalPrivateEndpoints` (`string[]`, never committed); each entry yields needles derived exactly like the endpoint's, and a loopback endpoint with no entry is a scan error (`tunnel-endpoint-missing`). The default `api.deepseek.com` endpoint yields no needles, because it is public.
- **Port rule.** The resolved port is a needle only when it is explicit and is not 80 or 443. A bare number is too noisy to match everywhere (sizes, counts, line numbers, IDs), so the port matches only in two contexts, with digit boundaries on both sides: (1) after a host-like token, as `:<port>` or `%3A<port>`, where the token is a dotted name or IPv4 address, `localhost` or a bracketed IPv6 address; (2) as the value of a key whose name contains `port` (case-insensitive), written as `<key>: <port>`, `<key> = <port>` or `"<key>": <port>`, quoted or not. The port alone in prose, or after a token with no dot, is not flagged. research.md records this trade-off.
- **Credential.** Taken only from `ANTHROPIC_API_KEY` and held in memory as a presence marker. It is never printed, logged, hashed into output or written. When it is unset, the scan has no credential needle and says so in the final line (`SCAN_CLEAN credential-unchecked`).
- **Digest key.** `provider.endpointDigestKey` is a secret needle exactly like the credential: held in memory only, matched in contents and paths, and never printed, logged or written. A hit prints only `DIGEST_KEY_LEAK`.
- **Tree.** `--staged` scans exactly the candidate index. Paths come from `git diff --cached --name-only -z --diff-filter=ACMR`, and each blob is read with `git show :<path>`, both through structured argv with no shell. Deletions are skipped, because their bytes are not in the candidate. A rename or copy is scanned under its new path, and the old name is not part of the candidate. `--all` audits the whole index: paths come from `git ls-files -z`, each entry is read with `git show :<path>` through structured argv, and the same needles, path rules and output contract apply. `--staged` stays the per-commit check; `--all` is required whenever the needle set changes (a new endpoint, digest key or `additionalPrivateEndpoints` entry) and before every publication of real-tier evidence, because a needle added later is invisible to `--staged` in unchanged tracked files. `--dir <path>` scans a named directory of retained evidence recursively.
- **History.** `--all` reads only the current index, so it misses a host committed in an earlier unpushed commit and removed by a later one, and it never reads commit messages. `--range <base>` runs before every push of a real-tier branch. It scans every commit in `git rev-list <base>..HEAD`. For each commit it scans the message (`git log -1 --format=%B <sha>`) and every blob the commit adds or modifies: paths come from `git diff-tree --root -r --no-commit-id --diff-filter=ACMR -z <sha>`, and each blob is read with `git show <sha>:<path>`. All git calls use structured argv with no shell. The same needles, path rules and output contract apply. A host removed by a later commit is still reported. A message hit reports location `commit-message:<sha>`.
- **Paths are data.** Every staged or indexed path, and every directory and file name under `--dir`, is scanned (raw and percent-decoded) against the same needles as file contents. A path hit is a leak even when the content is clean, reported at line `0`.
- **Output.** Only `<location>:<line> ENDPOINT_LEAK`, `<location>:<line> CREDENTIAL_LEAK` or `<location>:<line> DIGEST_KEY_LEAK` lines, plus a final `SCAN_CLEAN`, `SCAN_LEAK` or `SCAN_ERROR <code>`. `<location>` is the relative path only when no segment of it matches a needle and it is printable ASCII. Otherwise it is `path-hmac:<first 12 hex digits of HMAC-SHA256(path)>`, keyed by `provider.endpointDigestKey`. An unkeyed hash would let a reader hash guessable paths that contain a private host. That key exists for every non-default endpoint, which is the only case with a private-host needle, and the operator can still match a path locally with the same key. With no digest key (the public default endpoint) the only needle is the credential, and a path that contains a high-entropy credential cannot be guessed, so the location is then `path-sha256:<first 12 hex digits of the path's sha256>`. A matched value, a line's content and a needle are never printed or written anywhere. Raw child-process errors (which can contain paths) are never echoed; only the fixed error code is.
- **Exit status.** 0 clean, 1 leak, 2 scan error (unreadable profile, git failure, a blob read failing for an extant index path, no endpoint resolvable, a loopback endpoint without `privacy.additionalPrivateEndpoints`). Callers treat any nonzero result as blocking.
- **Testability.** Tests feed reserved sentinel endpoints (RFC 5737 / `.invalid`, with a non-default sentinel port) and a sentinel credential, and assert that stdout and stderr contain no sentinel substring on clean, leak and error paths, including for leaks found in paths.

**Shape** (`uc03-real-tier-profile/1`; unknown keys refuse):

```json
{
  "schema": "uc03-real-tier-profile/1",
  "campaignId": "uc03-real-tier-2026-11",
  "stateRoot": "C:/Users/<you>/.slop-loop/uc03-real-tier/state",
  "provider": {
    "endpoint": "http://<host>:<port>/v1/messages",
    "allowInsecureHttp": true,
    "endpointDigestKey": "<32 random bytes as 64 lowercase hex, generated locally>",
    "model": "cmc/deepseek/deepseek-v4.1-flash",
    "mode": "nonstreaming",
    "timeoutMs": 60000
  },
  "pricing": {
    "pricingId": "placeholder-unverified",
    "denominator": 1000000,
    "inputRate": 2000000, "cacheRate": 2000000, "outputRate": 8000000, "overheadRate": 0
  },
  "runLimits": { "perRunInputTokens": 400000, "perRunOutputTokens": 80000 },
  "limits": {
    "totalModelCalls": 24, "inputTokensPerRequest": 32768, "outputTokensPerRequest": 8192,
    "providerTimeoutMs": 60000, "activeExecutionMs": 900000, "repairs": 2, "reviewerIterations": 2,
    "materialReplans": 3, "commandTimeoutMs": 60000, "outputBytes": 1048576,
    "memoryBytes": 1073741824, "cpus": 1, "processes": 128
  },
  "image": {
    "label": "uc03-pytest:real-tier", "imageId": "sha256:<64 hex>",
    "base": "python:3.12-alpine@sha256:<64 hex>", "platform": "linux/amd64", "user": "1000:1000"
  },
  "privacy": { "additionalPrivateEndpoints": ["http://<host>:<port>/v1/messages"] },
  "catalog": { "path": "C:/coding agent/fixtures/uc03/catalog.json" },
  "artifacts": { "retainRoot": "C:/Users/<you>/.slop-loop/uc03-real-tier/artifacts", "retainRawStreams": false },
  "approvalPolicy": { "profileVersion": "real-tier-2026-11-14" }
}
```

`provider.endpoint` and `provider.model` may be omitted when `ANTHROPIC_BASE_URL` and `ANTHROPIC_MODEL` are set. `allowInsecureHttp` is required, and must be `true`, whenever the resolved endpoint is `http:`. `endpointDigestKey` is required unless the endpoint is the public default. `privacy` is required when the endpoint is loopback, and is otherwise optional.

- **Pricing table.** The transport requires pricing numerators (`deepseek-transport.ts:249-252`) and the profile requires a pricing identity, so a placeholder table stays only to satisfy those inputs and to report an estimate. It is not a price claim, and the user may replace it with their own figures at any time (`decisions.md:108`). Every cost figure the runs report is labelled `estimate-unverified`, and becomes `unknown` whenever usage is missing. It is never reported as zero, never compared with a cap, and never used to block a call. This is a recorded exception to FR-006's accounting rule: the user waived the economic cap in the 2026-11-14 real-tier operator decisions (`decisions.md:106-108`), so for this real tier `placeholder-unverified` pricing does not gate dispatch, while the per-run runaway stop (calls/tokens) still does. Outside that exception, unsupported accounting blocks dispatch.
- **Image.** `docker/uc03/Dockerfile` takes a required `ARG PYTHON_BASE`, which must be a digest-pinned reference. It installs `pytest==8.3.4` and its pinned dependencies at **build** time and creates user `1000:1000`. The run-time identity is the built image ID (`docker image inspect --format '{{.Id}}'`). T048 changes `runArguments` to reference the image by that content-addressed ID with `--pull=never`, so a run never contacts a registry; `--network=none` already blocks the container.
- **Limits.** Container: 60 s command, 1 GiB memory, 1 CPU, 128 pids, 1 MiB output, the values `docker/uc03/profile.json` already validates. Model and run limits are the reviewed `plan.md:69` proposal, except the command timeout (60 s instead of 30 s, to absorb container start on Docker Desktop).
- **Protected artifact profile.** Never retained: the credential, the endpoint URL/host/port, raw prompts, raw provider bodies, raw container streams (`retainRawStreams` must be `false`), hidden grader payloads and fixture sources. Retained under `artifacts.retainRoot` and the session evidence directory: sanitized reports, usage and receipt records, digests (including `endpointDigest`), bounded sanitized diagnostics and the diff. Fixtures stay local-only (`specs/001-verified-code-repair/contracts/decisions.md:188-190`).

## (e) Usage limits: runaway stop, no economic cap

The user serves the model on their own deployment and asked not to limit usage, so FR-006's "no user economic cap" stands (`spec.md:82`, `decisions.md:51,107`). There is no USD cap, no cross-run spend ledger and no budget command. What remains is a **runaway stop**: finite per-run token and call limits, enforced in code before dispatch and failing closed, as `context/runtime_policy.md:23` requires for every token limit.

| Limit | Default | Enforcement |
|---|---|---|
| Per call | 32,768 input, 8,192 output tokens | Existing profile limits and transport admission (`deepseek-transport.ts:151-152`) |
| Calls per run | 24 (`limits.totalModelCalls`) | UC-04 task accounting (existing) and the run limiter below |
| Tokens per run | 400,000 input, 80,000 output (`runLimits`) | Run limiter below |

**Run limiter (T049).** `createRunUsageLimiter(limits)` is passed to `createDeepSeekTransport` as a new `runLimiter` option and runs inside `execute` after `admit` and before `fetchFn` (`deepseek-transport.ts:277-283`).

1. Key the counters by the request's `(taskId, runId)`. A request without both refuses.
2. Before the call, refuse with `{outcome:'denied', reason:'RUN_USAGE_LIMIT_REACHED'}` when the run has already made `totalModelCalls` calls, or when the run's charged tokens plus this request's admitted maxima would exceed either per-run token limit. This is the transport's existing pre-dispatch path, so UC-04 records an undispatched outcome.
3. Count the call before `fetch`, and charge its admitted maxima as provisional tokens.
4. After the call, replace the provisional charge with the observed usage **only** for a validated 2xx response with parsed usage. In every other case after `fetch` was invoked (timeout, abort, network error, 4xx/5xx/429, malformed or usage-less body), the call keeps its full admitted maxima, so unknown usage never counts as zero.
5. Counters are in-memory, per transport instance. A run never spans processes in this scope, because restart is excluded. A process that starts a new run gets new counters, and UC-04 task accounting remains the durable authority for task budgets (`data-model.md:3`).
6. Absent, non-integer or non-positive limits refuse construction, so readiness is `unavailable` (`run-limits-invalid`).

**Cost reporting.** Each call records usage tokens (or `unknown`) and an `estimate-unverified` cost computed from the placeholder table. Run totals sum only known parts and say `incomplete` when any part is unknown. No figure is labelled actual or billed.

## (f) Evidence runs

All runs use the T050 production assembly, bound per task by T061, and the operator profile, and retain artifacts under `.agent-work/<date>/uc03-real-tier/evidence/<task>/` (ignored). Detailed reports go to the ignored `docs/verification/` files the UC-03 ledger names. **The UC-03 ledger (`specs/001-verified-code-repair/tasks.md`) records acceptance of T024/T025/T026/T066/T028; this feature's ledger records only that its run task delivered the evidence.** Per the operator decision (`decisions.md:109`), worker-built UC-04/UC-05 code counts toward X04-STATE/X05-GATE for these runs. Every UC-03 acceptance entry must state that this rests on the user's single delegated attestation and is not Thanh Tan's or Trong Tan's delivery or signature.

| Run | Cases and command | Pass criteria | Fail / not-run |
|---|---|---|---|
| **T024 containment** (T051), zero model calls | C06–C11 from `tests/runtime/security/uc03-isolation.test.ts`, re-run through the production guard/view/executor in real containers: `node dist/tests/runtime/security/uc03-real-containment-probe.js` with `UC03_REAL_TIER_PROFILE` set | Hostile pytest cannot read `.env`/key/embedded-secret sentinels, write source or existing tests, or reach the network; no writable canonical volume; required secret-bearing source refuses before execution; admitted bytes match canonical digests; scratch cannot replace canonical files; OOM/timeout rows are killed within limits; no-shell argv recorded; zero transport fetches | Any sentinel read, write or network success, a missing image/daemon, or an unsupported junction platform: fail or not-run, never pass |
| **T025 approval gating** (T052), zero model calls | C13 allowed/pending/approved/rejected/revised/stale/forbidden decisions, and plan approval before edits, with the production UC-04 store (temp root) and UC-05 service: `node --test tests/runtime/integration/uc03-approvals.test.ts`; Docker rows: `node dist/tests/runtime/integration/uc03-approvals-real-probe.js` | No edit before explicit plan approval; stale/rejected/forbidden decisions cause zero patches and zero executor calls; a revised plan needs a fresh decision; continuation re-observes; no `ScriptedApprovalPort` on the path | Any automatic approval or edit before a decision: fail |
| **T026 route** (T053) and **T066 matrix** (T056), controlled, zero model calls | Gaps at UC-03 `tasks.md:197` (T053) and `:527` (T056), witnessed in new focused files: `node --test tests/runtime/unit/uc03-graph-gaps.test.ts` and `node --test tests/runtime/contract/atomic-admission-matrix-gaps.test.ts`, plus emitted counterparts. The legacy `uc03-graph.test.ts` (112,846 bytes) and `atomic-admission-matrix.test.ts` (198,939 bytes) are read-only inputs, never edited, so the size rule applies only to the files these tasks create or touch | Every recorded gap has an asserting row that failed before its fix and passes after (or is explicitly re-dispositioned with evidence); all 22 matrix cases assert the Section 10 fields | A gap without a witness keeps the task open |
| **T028 real success route** (T054, with runner and gate built and tested in T059), live model calls | One guarded invocation: `node dist/tests/runtime/integration/uc03-success-real-run.js --campaign`. It runs the operational preflight (T060), then one conformance call, which requires the returned model identity to equal `po/deepseek-ai/deepseek-v4.1-flash-1017` exactly, then C01 (≤ 2 attempts), C02 (1 attempt), the C16 report from the C01 run, and the C10 refusal rows, all in order. A failed preflight or conformance call ends the campaign with zero case dispatches. The runner writes a conformance receipt bound to candidate SHA, `profileDigest`, `endpointDigest` and model id. A `--campaign` whose conformance fails invalidates every earlier receipt for that candidate, profile, endpoint and model. A later single-case invocation (`--case <id>`) binds to the most recent campaign in the same evidence directory whose conformance succeeded and has not since been invalidated, and refuses with zero fetches when none exists. Checker: `node dist/tests/runtime/integration/uc03-success-real-evidence.js --evidence <dir>` | C01: baseline failure persisted, explicit plan approval, model-generated patch, focused/regression passes, protected tests unchanged, fresh reviewer accepts, independent snapshot grade passes on the same final snapshot. C02: expected clarification pause. C16: safe report. C10: a call over the per-run limit (or with absent limits) gives zero dispatch; pre-network durable reservation and observed-usage settlement in UC-04 accounting recorded. Requested/returned model, `endpointDigest`, scheme, profile, image, command-view digest and owner revisions recorded; cost labelled `estimate-unverified` or `unknown` | Model identity mismatch: stop, not-run. Failed repairs are retained observations. Credential bytes or the endpoint URL/host in any artifact: fail. Runaway stop reached: honest incomplete. **No G-REAL/SC-001 claim and no T011 change, whatever the outcome** |

The T028 runner drives `runUC03GraphV02` (`src/uc03/graph-v02.ts:93`) and `createSnapshotGrader` (`eval/uc03/workflow-grade.ts:261`) directly. It does not run the evaluation service or the `evaluate run` CLI, which are T011's path. The runners are named `*-probe.ts`/`*-run.ts`/`*-evidence.ts`, so the CI globs (`scripts/ci/run-runtime-tests.mjs:20-21`) never run Docker or live model calls.

**Real final-snapshot grading (T062, operator decision 2026-11-18).** The T028 independent grade uses a host-owned isolation authority (`src/runtime/real-tier-grader.ts`) and a Docker grader executor (`src/foundation/docker-grader-executor.ts`), passed by the operator entry to `createSnapshotGrader`. The authority admits a pinned hidden check only for the exact measured final snapshot, grading profile and bounds, and executor identity, through an additive admission kind whose provenance the grading module verifies against the issuing authority; the `'injected-mock-isolation-admission'` route and its refusals are unchanged, and neither route can borrow the other's admission. The executor runs over a separately isolated, read-only copy of that snapshot with a host-private grader mount, network off and finite resources, and the snapshot digest must match before and after the attempt. A real-route grade is labelled real-tier with its admission and executor identity; a mock-route grade keeps the controlled-tier limitation; neither claims G-ISOLATION, G-REAL or SC-001. Missing material or capability is not-run with zero executor calls.

## (g) Non-goals and provenance limits

Not released and not planned here: running T011, any G-REAL/SC-001 claim, T017 browser acceptance, G-RESTART or any restart claim, merge, T039. G-OWNERS stays single-attested, and the workers' UC-04/UC-05 code is not Thanh Tan's or Trong Tan's delivery. It counts toward X04-STATE/X05-GATE for these evidence runs only, by the user's decision (`decisions.md:109`). Also out of scope: an economic cap or spend ledger, verified pricing, a provider SDK, streaming, thinking mode, provider tools, automatic retry, a second task ledger, canonical schema changes, a production default profile in the repository, any real endpoint value in a tracked file, and changes to T001–T039 text or checkboxes.

## (h) Failure and recovery

| Failure | Required behaviour |
|---|---|
| Provider timeout after possible dispatch | Transport `uncertain`; the run limiter keeps the full admitted maxima; the UC-04 attempt stays uncertain. No retry; the run ends incomplete. Rerun only by an explicit new operator command on a fresh task |
| Provider 5xx / 429 | Observed failure; usage unknown, so the full admitted maxima stay counted. No retry or backoff loop; the run ends incomplete with a `provider` diagnostic. The operator waits and starts a fresh run |
| Run usage limit reached mid-run | Next call refused before `fetch` (`RUN_USAGE_LIMIT_REACHED`), zero dispatch; the graph ends incomplete and the task stays recoverable |
| Endpoint unreachable / connection refused | Treated as possible dispatch (`uncertain`), no retry; T054 stops after the conformance call fails |
| Insecure endpoint without acknowledgement | Profile refuses to load (`insecure-endpoint-unacknowledged`); zero effects |
| Endpoint or model ambiguous, or URL drift | Readiness refuses (`endpoint-ambiguous` / `model-ambiguous`); a per-call `href` mismatch is denied before `fetch` |
| Returned model identity mismatch, or conformance timeout / 5xx / 429 / unreachable | The campaign ends after exactly one fetch, with a nonzero exit, a sanitized failure record and zero case dispatches. A later `--case` invocation refuses without a matching receipt (T059 gate tests) |
| Container OOM / timeout | Executor reports a failed check with the kill reason; no pass and no retry beyond the existing bounded repair allowance; the container is removed with cleanup that preserves uncertain evidence (T004) |
| Docker daemon absent or image missing | Static assembly stays effect-free and reports `assembly-ready` only. The separate operational preflight (T060; see "Operational preflight and CLI metadata" below) then reports `docker-unavailable` or `image-mismatch` before any task allocation, and probes and runners report not-run with a nonzero exit |
| Uncertain effects | Routed per effect class (§(b)2) through the T058 gate. Baseline write: `committed` resumes from the owner record, `absent` permits a fresh attempt under new authority, `unknown` blocks. Replan: `committed` resumes; a lost write with no record is `unknown` and blocks in this scope. Provider and patch: `committed` resumes and `absent` (a claim closed unattempted) permits a fresh attempt, but a ref with no record or an unrecorded dispatch stays `unknown` and blocks the task permanently in this scope (no provider query, no repository patch reconciliation); the only path forward is a fresh task. Never blind replay (`context/runtime_policy.md:25`) |
| Stale approvals | UC-05 service refuses stale or changed bindings; a fresh decision is required; zero patch or executor effect |
| Credential missing | Readiness `unavailable` (`credential-missing`), zero effects |

## (i) Operational preflight and CLI metadata

**Two readiness stages.** Static assembly (`createHostAssembly()`, T050) is synchronous and effect-free: no spawn, fetch, task write or file write. The resolution it returns adds two optional members the CLI loader validates (T060):

- `metadata`: a frozen, safe projection `{ profileDigest, endpointDigest, endpointScheme: 'https' | 'http', insecureHttpAcknowledged: boolean, model, imageId }`. The CLI accepts exactly these keys, checks each against a fixed pattern (sha256 digests, the identifier rule at `src/cli/evaluate.ts:69`), and refuses anything else (`HOST_METADATA_INVALID`, exit 4).
- `preflight`: an async operational observation, `() => Promise<{ ok: true, dockerServerVersion, imageId } | { ok: false, reasonCode: 'docker-unavailable' | 'image-mismatch' }>`.

**Permitted seam.** The preflight is a trusted host-controller observation, not an agent tool. It runs exactly two fixed argv commands through `structuredSpawn` (no shell, minimal environment, 10 s timeout, 4 KiB output): `docker version --format {{.Server.Version}}` and `docker image inspect --format {{.Id}} <profile imageId>`. Neither value comes from a model, a task or argv. This stays within `context/tools_permissions.md:3` (deterministic enforcement in tools) and `:22` (allowlisted commands only): the model can never invoke it, and it reads no repository content. It also implements `context/runtime_policy.md:15` ("Refuse execution when required isolation cannot be established") before any task allocation.

**CLI integration (T060).** `evaluate preflight` and `evaluate run` call `preflight` after `prepareAssembly` and before any allocation. Readiness output adds `assembly: 'ready'`, `operational: 'ready' | <reasonCode>` and the validated `metadata`; `readinessReport` (`src/cli/evaluate.ts:213-222`) serializes nothing else. When host-file `requestedModel` (`:121`) differs from `metadata.model`, readiness refuses (`HOST_MODEL_MISMATCH`, exit 4). Absent `metadata`/`preflight` keeps today's behaviour for existing controlled assemblies. `src/cli/evaluate.ts` is 20,018 bytes, so host-file loading and assembly resolution move to `src/cli/evaluate-host.ts` first. T051–T054 call the same `preflight` member before their first effect.

**host.json** (outside the checkout, beside the profile; every value comes from the operator's own setup):

```json
{
  "profileId": "uc03-runtime-evaluation-v1",
  "profileDigest": "sha256:<64 hex>",
  "configDigest": "sha256:<64 hex>",
  "pricingDigest": "sha256:<64 hex>",
  "requestedModel": "cmc/deepseek/deepseek-v4.1-flash",
  "adapterVersions": ["uc03-real-tier/1"],
  "contractVersion": "uc03-host-composition/2",
  "revisions": { "statePort": "<40-hex commit SHA>", "...": "one entry per production component" },
  "assembly": "dist/src/runtime/real-tier-assembly.js"
}
```

`node dist/src/cli/real-tier-scan.js --print-host-template` (T057) prints this template, with the digests computed from the loaded profile and the revisions taken from `git rev-parse HEAD`. It never prints the endpoint.

## (j) Real custom-bug route — 2026-11-28

This section implements [integration contract](integration.md) §1's typed bug source on the real console without changing it. The real console stays catalog-pinned for graded runs and adds one optional `customRoute`.

**Trusted inputs only.**
- `repositoryIds` are the repository IDs of the admitted catalog's pinned fixtures; `checkSetIds` stays `['checks-configured']`.
- A submission's `repositoryId` selects the **template**: the first admitted catalog entry, in catalog order, whose pinned fixture task has that repository ID. The template supplies the repository working copy, the canonical repository and config fields, the limits and the configured checks.
- The reporter's `bugInput` supplies only six public fields: `goal`, `observedBehavior`, `expectedBehavior`, `reproduction`, `acceptanceCriteria` and `constraints` (default `[]`).
- Nothing else comes from the submission: no path, command, check definition, limit, ID or permission. Reporter text is data, never policy.

**Intake.**
- A `needs-info` submission never reaches the route; the existing service persists it with its bound questions.
- A complete submission yields one `BugTask`, built by replacing exactly those six public fields on the template's validated fixture task. It is then validated by the existing UC-03 BugTask validation, and must satisfy `taskMatchesSource`.
- Each experiment gets a fresh task, run and workspace identity and a fresh working copy. It never reuses a catalog case's identity or owner state.

**Execution.**
- The same per-case real assembly path runs as for catalog cases: fresh assembly with drift checks, Docker readiness, the seed, owners and sessions.
- The same approval, direction, clarification and cleanup handling applies.
- The custom route's coder budget is the admitted profile limits, the same as catalog routes.

**Reporting.**
- The custom route carries **no** `workflowReport` and no grader. Its reports are exploratory: scope exploratory, grade `not-run/unpinned-criteria`, `suiteAcceptance` `not-applicable`.
- They never borrow a catalog case's pins, grade or acceptance, and verified workflow checks are not independent evaluation acceptance.
- The submission's ID and digest are recorded as integration §1 requires.

**Refusals.**
- These refuse before any seed or model call: an unconfigured repository or check set, a missing template, an invalid resulting task, Docker not ready, or drift.
- The only active-experiment limit is the existing one.

**Verification.**
- Controlled tests cover: template selection, the six-field replacement, refusal of submission-supplied extra fields, fresh identity per experiment, exploratory ungraded reporting, and that no catalog grade or pin is touched.
- The real evidence is an operator-driven browser run labelled real-route custom-bug, exploratory, ungraded.

## (k) Real approval operation deadline (#286) — 2026-11-28

**Defect.** Real-tier owners built their UC-05 policy profile from `DEFAULT_POLICY_PROFILE`, the `uc05-local-v1` fixture vector, which the [UC-05 policy contract](../../003-uc05-human-approval/contracts/policy.md) calls "test vectors only, not production recommendations". The real approval host therefore bounded every operation (resolve, list, decide and the rest) by that fixture's 2,000 ms. Real operations read the durable journal and state and renew the action lease. Under ordinary host load (Docker checks, the browser, parallel work) `resolve` overran 2,000 ms. That ended the run `INCOMPLETE` at `AwaitPlan` with `approval/unknown/approval-operation-deadline-exceeded`, and `GET /approval` returned 409. Six parallel serve-suite runs under CPU load reproduced it (`operation: resolve; deadlineMs: 2000`).

**Rule.** The real tier's approval profile keeps every other fixture field, but sets `operationDeadlineMs` to the real-tier constant **15,000 ms**. The constant is finite, still bounds a context provider that never settles, and stays far below the profile's active-execution budget.
- Policy validation still applies; command-rule timeouts must stay at or under the deadline. The shared UC-05 validator (`src/contracts/approvals/v01/policy-validator.ts`) capped `operationDeadlineMs` at 2,000 for every profile. The cap is raised to 15,000 under the 2026-11-28 delegated UC-05 amendment (decision record); every other cap is unchanged.
- No operation is retried automatically.
- Controlled-tier fixtures and UC-05 test vectors keep 2,000 ms.

**Verification.**
- An approval service under the real-tier profile resolves when its context load takes longer than 2,000 ms but less than the real deadline.
- The same load under the fixture profile still times out.
- A load that never settles still times out at the real deadline.
- The real serve suite passes under the same parallel load that reproduced the defect.

**Amendment (2026-12-11): the deadline covers the fence's workspace observation.** In the success campaign's real C01 run, a plan request recorded its pending decision and paused the task, then fenced the pause inside one workspace `approval-activity` operation. That operation verifies the isolated daemon and anchor before it lends its metadata read, and it ended about 36 s after the request. The 15,000 ms deadline had already expired, so `requestDecision` threw `approval-operation-deadline-exceeded`, approval admission closed, and the run ended `INCOMPLETE` at `AwaitPlan` while the owner held a valid pending request and the operator was never asked.
- The real-tier constant is now **60,000 ms**; the shared validator cap rises to the same value and every other cap is unchanged. Fixture profiles keep 2,000 ms.
- The plan-request failure reason now carries the owner's fixed refusal code, so a deadline reads `approval-operation-denied; code: approval-operation-deadline-exceeded`.
- A campaign case row records the graph's reasons for any result that neither completed nor paused, as the fact `reasons`: at most four, each at most 160 bytes, with quoted fragments, path-like tokens and digests replaced.
- Controlled verification: with the deadline at 15,000 ms a daemon that answers the first post-plan call after 16 s leaves C01 `INCOMPLETE` at `AwaitPlan`; at 60,000 ms the same run reaches the operator decision.
- No owner, approval, custody or binding check changed; only the time bound did. The 36 s figure is one observation on one host.

## (l) Terminal release and the operator-ended clarification (#311, #314) — 2026-11-29

**Defects.**
- **#311:** a finished real console run releases its host working copy, but never its Docker workspace volumes. `releaseWorkspace` runs only when initial setup fails. Completed, ended, incomplete and thrown runs, both catalog and custom, all keep their repository and scratch volumes, so repeated operator runs pile them up.
- **#314:** when the operator ends a run at an open clarification, the evaluation graph calls `onClarificationEndAccepted` before the run is graded. The console maps that hook to session retirement, which deletes the working copy, so the grader cannot read the final tree. In the 2026-11-29 live run, C02 was graded pass while waiting, then `not-run (invalid-observation)` after End.

**Rules.**
1. **Release is a terminal step.** Releasing a session removes its working copy and calls the assembly's `releaseWorkspace` for the session's task and workspace. It runs only after all applicable report and evidence work (such as grading and any final-tree freeze and recheck) has finished or failed. It never runs while the run is `waiting-approval` or `waiting-info`. A release that fails is retried by the next bind's sweep of terminal sessions. It never changes the run's outcome or grade.
2. **Accepting an end is not a release.** When an end is accepted at a clarification, the session is marked terminal at once, so further directions are refused. Resources are released only by the terminal hook, after the report is graded.
3. **An operator end keeps the clarification grade.** The clarification predicate also holds for an `INCOMPLETE` run whose pinned expected wait is `waiting-info`, but only when a bounded host-held fact shows the operator ended the run there: the validated owner record must be at `NeedsInfo` with an open, unanswered clarification, and the result must carry `human-directed-termination`. That fact is part of the evidence digest. The no-speculative-patch and no-uncertain-effects rules are unchanged. Any other `INCOMPLETE` run with that expected wait still fails.

**Verification.** Controlled tests show:
- release on completed, ended, incomplete and thrown runs, for catalog and custom routes;
- retention while a run waits for approval or info;
- an ended C02 graded pass;
- an ended run with a speculative patch graded fail;
- an `INCOMPLETE` run that the operator did not end graded fail.
