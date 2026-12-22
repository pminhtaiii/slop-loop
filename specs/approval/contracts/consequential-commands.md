# Bounded consequential commands: UC-05 teacher correction

Status: targeted T031 design, not delivered capability. The 2026-12-11 user request releases implementation subject to independent design review, registered exact ownership and actual verification. All real effects below occur in a disposable task-owned Docker workspace, with no host credentials or public-network publication. A commit is an exported Git artifact of the task's actual repaired source; it is not a commit to the contributor checkout.

## Public API shape

Expose only a task-bound producer, not a mutable global registry:

```ts
type ConsequentialIntent =
 | { kind: 'install-package'; packageId: string; version: string }
 | { kind: 'git-commit'; message: string }
 | { kind: 'git-push'; remoteId: string; destinationBranch: string };

interface ConsequentialCommands {
 prepare(intent: ConsequentialIntent, state: TaskState): Promise<PreparedOperation | Refusal>;
 admit(operationId: string, state: TaskState): Promise<PendingApproval | AdmittedOperation | Refusal>;
 execute(operationId: string, state: TaskState): Promise<RepositoryCommandResultV02 | Refusal>;
}
```

PreparedOperation exposes a normalized action, safe exact-command presentation and public operation ID. The private registry owns its tuple (task/run/workspace/scratch volume/recipient/image/fingerprint/intent/action digest). A caller-created ID, action object or purpose field is never authority. prepare obtains a fresh bounded fingerprint but performs no commit/install/push. Missing prereqs produce typed refusal before approval.

execute reuses current UC05 resolve/validateBinding/issueActionDecision and the existing repository guard/receiver, not arbitrary `spawn`, generic callback or forged observed receipt. It does not decide for the human. The trusted CLI remains the actual decision channel.

## Finite operations and trusted configuration

Common restrictions:

- Fixed executable selected by host, no shell, no executable path from user.
- Reject unknown keys/flags, environment overrides, credential strings, control characters and unbounded messages/output.
- All paths are under the exact task scratch volume; reject symlink/hardlink/non-regular entries and traversal before effect. There are no host bind mounts or Docker sockets.
- Immutable registry maps remote IDs and package IDs to host-provided values; argv cannot choose a URL, repository path, package index, wheel path, Python path or target directory.
- Protected destination branches come from trusted config plus mandatory defaults `main`, `master`, `development` (and the actual configured main branch). The remote must be a host-created local bare repository; never trust repository branch config or a requested refspec as the protected-branch list.
- Git branch grammar: bounded conservative ASCII segments, no `..`, `.lock`, leading dash, slash tricks, glob, colon, `@{`, deletion refspec, force, mirror, tags, all, push-option or remote helper. Construct exactly `HEAD:refs/heads/<approved branch>` after validation. Refuse protected destinations before creating a pending request.

Commit:

- Cwd is host-owned scratch checkout copied from the admitted source snapshot. Show changed paths, bounded diff summary, verification status and exact proposed message.
- Use the exact plain normalized Git argv specified below; safe Git configuration is host-owned, fingerprinted and immutable during the operation.
- Stage an explicit already-approved/validated source tree through a fixed trusted preparation step, never unbounded `git add` through a model callback. The index tree and worktree digest are part of consent; reject any later drift.
- Git identity is a fixed noncredential task identity in host-owned config. No global/system config or inherited GIT_* environment.
- Refuse submodules, alternates, replace refs, externally referenced gitdir, filters and hooks; scratch checkout config is constructed by the trusted helper, not copied from source .git.

Push:

- Fixed local bare remote mapped by remoteId inside the same scratch workspace; display destination path and branch.
- No network protocols; `protocol.allow=never` with an exact local-file exception, no ext/ssh/http/helper. Config/hook suppression applies on both the source checkout and host-created remote.
- New branch or fast-forward only; no force/deletion/implicit push.default. Bind source HEAD plus destination ref value into the operation fingerprint, then recheck both before effect.

Offline package:

- Only prepared digest-pinned **wheel** assets, never sdist/setup.py/path/URL from repository data. Immutable image package registry maps `(packageId, version)` to fixed wheel hash/path.
- Fixed command equivalent to `python -m pip --isolated install --disable-pip-version-check --no-index --no-deps --no-compile --target /workspace/scratch/packages/<owned-id> <fixed-wheel>`; version upgrade uses a host-defined distinct version target or explicit validated replacement policy.
- No install into image/system/site-packages, no editable installs, no custom build backend. Verify wheel RECORD/hash and actual installed module metadata under the owned target after the command.
- Existing interpreter fallback must remain forbidden for all other modules/argv. Recognize a host-issued finite operation before generic interpreter rejection, not a string prefix exception that any caller can forge.


## Code facts that require actual changes

1. `repository-receiver.ts:executeWithin` obtains a **read** lease before claim. `docker-command-executor.ts:#execute` obtains another read lease when the attempt exists, then releases that second lease in its finally block. Wrapping this pipeline in a writer lease deadlocks.
2. `repository-claim-lifecycle.ts:assertCurrentCommandFenceV02` requires `lease.kind === 'read'`. Changing acquisition alone still fails at the invocation fence.
3. `normalizeCommandResult` accepts exit failure, timeout and error as well-formed observations. Receiver currently calls `createCommandOutcomeReceipt(..., normalized ? 'observed' : 'uncertain', ...)`; therefore a well-formed timeout currently settles as an observed command. This is suitable only for observed process diagnostics, not proof of consequential effect completion.
4. `RepositoryOutcomeRecoveryV02.record` retains the exact receiver lease on uncertainty/save failure. Outcome recovery owns that lease until settlement. Any new executor-owned writer release would violate that ownership.
5. `StatePortStore.statePath(taskId, name)` stores records under `<dirname(DurableStore.getClaimPath(taskId,'task'))>/v02/<name>`. `StatePortStore.locked` delegates to the **strict task lock** also used by claim, beginAttempt and recordOutcome. The budget journal lock is a different resource and must not be used for consequential records.
6. `state-port-v02-claims.ts:recordOutcome` reads existing claim/attempt under that lock; observed outcomes settle and clear activeClaimId. The process-local executor consumedAttempts map cannot prohibit a new attempt after restart/settlement.

## T031 scope and real product semantics

Commit exports the **actual admitted repaired source revision**, after current verification/plan checks, into a host-created task-owned Git artifact checkout and commits that exact tree. It is an exported Git artifact, not a pretend mutation of the canonical source or user host repository.

Push publishes that actual exported commit to an explicitly admitted workspace-local bare remote and destination feature branch. No public network/credentials are introduced. The host provides a mandatory protected-branch policy including its actual main branch, main/master/development and configured protected branches; a user cannot replace it.

Package install/upgrade changes the task's **active isolated package environment**. The normal task consumer resolves a host-owned active-environment pointer. An upgrade is complete only when that consumer imports the expected new version through the new active pointer; installing v2 into an unused directory is not a pass.

## Actual normalized action and executed tuple must agree

The newly implemented `src/approvals/consequential-policy.ts` explicitly refuses git argv starting with global options. Keep the normalized factory Git action **plain** `git commit -m <message>` or `git push <trusted-remote-name> HEAD:refs/heads/<approved-feature>`. Do not introduce leading `-c`, `-C`, `--git-dir` or aliases. The real executable and argv dispatched by StructuredCommandExecutor must equal the action the human inspected. Do not normalize plain git then secretly execute an unrelated wrapper or different argv.

Safe Git configuration belongs in the host-created scratch checkout/remote configuration and host-fixed executor environment, not user argv: disable hooks by pinning core.hooksPath to an image-owned immutable empty directory, disable signing/fsmonitor/external filters/submodules/replace refs, use fixed noncredential identity, disable system/global config and terminal prompting, and allow only the exact trusted local-file transport. Fingerprint the complete host-created repo/remote config and internal metadata under the writer lease and revalidate before dispatch. No source .git/config is copied. No model/user environment keys are admitted. Extend the private controller/plan executable policy for git **only with a validated consequential capability**; absence of capability retains default git refusal at both layers.

For package operations, normalized and dispatched tuple is the actual finite `python -m pip ... --isolated --no-index --no-deps --no-compile --target <owned-staging> <image-wheel>` command. The policy's narrow package branch already classifies it APPROVAL_REQUIRED; classification itself supplies no executor authority.

Use a fixed image-owned helper `/opt/uc05/consequential.py` only through authentic controller-owned **preparation/measurement/postverification** operations. It never substitutes a user-visible git/pip action, never accepts arbitrary code/exec strings, and emits bounded measured metadata. Package active-pointer switching is an additional explicitly presented host effect within the same live operation/attempt, after real pip output and environment verification, before canonical outcome settlement. Failure of that switch leaves the entire operation uncertain. Never describe this effectful switch as a read-only postverification callback.

Prepared UC05 image includes the fixed helper, pinned git/pip, harmless wheel v1/v2 assets and their digests. Runtime remains image-digest-pinned, RO root/source, scratch RW, network none, nonroot, capped CPU/memory/PIDs/time/output. Build-time installation is not counted as approved runtime package installation.

## Branded borrowed exclusive lease (mandatory implementation path)

Add a module-private WeakMap in `DockerWorkspaceManager` or a private companion owned by that same manager. It binds a nonserializable borrower token to `{originalLease, workspaceId, operationScope, canonicalRevision, fencingGeneration, actionDigest, attemptId?, open}`. Only the manager issues it from a currently active original **writer** lease. It checks map identity/current writer ownership and active authentic lifecycle scope on every borrow validation. Structural objects or tokens from another manager/scope/workspace refuse.

- Receiver selects writer acquisition only for a real host-issued consequential operation. Normal commands retain read acquisition.
- Receiver passes the manager-issued borrower token through a **companion** ExecuteCommandParams option; canonical UC03 signatures remain unchanged.
- Executor detects a genuine token, validates exact action/attempt/scope/fence, uses the original writer lease for assertAttemptIdentity and skips both its own acquireReadLease and its `executionLease.release()` branch. No public `release` method is exposed on the borrower token.
- Invocation fence accepts `read` normally; accepts `write` only with validated consequential capability plus this manager-owned token. Merely changing `lease.kind` or accepting any writer is forbidden.
- Receiver owns the original lease. Clean observed-and-settled completion releases it exactly once in receiver finally. Pre-claim failure releases it. Claimed/unattempted closure and attempt-start uncertainty follow existing keepLease semantics. Any uncertain outcome, ambiguous save or outcome keeper retains it. Executor cleanup never releases the original.
- Borrower validity remains open until receiver transfers custody to outcome keeper or releases it. Borrowing ends when execute returns; a retained outcome lease does not allow another invocation. Later recovery can release the original through existing keeper settlement; it cannot create a new borrower.
- When process dies, no serialized borrower grants authority. Existing workspace owner recovery/fencing plus new operation journal determines uncertainty in the fresh process; definite predecessor death is required by existing owner-recovery protocol.

## Companion durable operation identity and storage

Add `src/persistence/adapters/consequential-operation-store.ts` and a small closed-schema validator/type module. Construct the adapter from the same **StatePortStore** and task binding as the real DurableStatePortV02; never from task/model supplied directory paths.

Exact private records: `StatePortStore.statePath(taskId, 'consequential-' + operationId + '.json')`, where operationId is a safe bounded ID issued by host. Optional immutable observation record uses `consequential-observation-<operationId>.json`. No extra directory hierarchy or independent lock. Every read/compare/write uses `StatePortStore.locked(taskId, ...)` and existing writeJson/strict containment semantics; never hold that lock while calling statePort.claim/beginAttempt/recordOutcome (they reacquire it).

Record fields (bounded closed schema): schemaVersion; task/run/workspace/repository/scratch-volume identity; image digest; operationId; operation kind; normalized action/actionDigest; original source revision and admitted manifest digest; input fingerprint; target identity; policy/plan binding; decision ID/digest; recipient incarnation/generation; phase; claim/attempt ID when assigned; immutable dispatch-intent timestamp; expected effect; observed effect hash/ref when available; linked outcome receipt ID; spent boolean. No arbitrary raw stream, credential, host path or untrusted script.

Phases: prepared -> approved-bound -> **spent-intent** -> verified-effect -> settled; any ambiguous post-intent path -> uncertain. `spent` becomes true before possible effect and is never reset, including on failure, successful settlement, process restart or recoverable journal corruption. Prepared/approved does not grant launch. Missing, malformed, contradictory or torn companion records refuse; absence is not proof of nonexecution when a related claim/attempt/action exists.

Public adapter operations are compare-and-set methods, not arbitrary write:

- prepare(binding, immutable operation) creates or confirms identical prepared state; conflicting reuse refuses.
- bindDecision checks exact current decision/action/source/recipient under task lock.
- spend(operationId, claim, attempt) validates stored operation, existing durable claim/context/attempt/control and matching recipient, then atomically writes+reads back spent-intent. It rejects any spent/prior attempt. Caller must already own the manager writer lease. Failure/unknown write outcome means **no launch**, retains existing open attempt/charge and blocks future execution.
- observeVerifiedEffect attaches a postverified bounded effect, never changes the attempt or clears spent.
- attachSettlement confirms exact existing durable outcome/claim settlement and links receipt; it cannot infer success or issue a second execution.
- loadForRecovery reads records and linked owner claims/outcomes; it never creates a new operation identity or clears uncertainty.

Important crash windows:

- Death after beginAttempt but before spend: open owner attempt blocks replay. Recovery may classify definitely non-dispatched only using existing authentic launch evidence; no automatic retry is necessary for this scope.
- Death after spend before launch: spent remains conservative uncertainty, no replay even if the effect appears absent.
- Death after effect before observation: spent + open claim/attempt blocks replay. Fixed read-only postverification can identify the effect, but initial release may retain uncertainty and require operator reconciliation instead of inventing an owner reconciliation receipt.
- Death after observed effect before canonical recordOutcome: spent remains; no repeat effect.
- Death after successful settlement before attachSettlement: a fresh process validates the existing outcome and verified companion observation and repairs metadata linkage only; it never launches again. Missing companion observation with a settled diagnostic cannot imply successful consequential effect.

Successful repeated execute returns retained verified metadata only after validating its links/current artifact; it never creates a second claim/attempt. A genuinely revised user intent requires fresh operation ID, fresh action fingerprint and fresh human decision. It cannot reuse the old approved decision.

## Critical effect sequence and settlement rule

1. Task bootstrap creates host-owned artifact root/checkout/remote/environment target and registers the immutable image helper/capability. Canonical source admission excludes secrets/.git as before. Bootstrap is not allowed to execute commit/install/push on behalf of the operation.
2. Prepare snapshots the exact latest **settled repaired canonical revision**, from existing task state and admitted measured source view, under workspace custody. The fixed helper copies only that inventory into scratch artifact checkout (never source .git), removes stale export paths, and measures resulting tree. Existing baseline or a freshly fabricated unrelated repo cannot substitute for repaired source. The candidate is revalidated against task revision before display and before effect.
3. Approval presentation contains necessity, actual changed paths/diff summary, verification status, exact command and effects. UC05 request/decision/control/history remains the human channel. Rejected/paused task prevents all subsequent operations.
4. Execute acquires receiver-owned exclusive writer lease, validates current real workspace scope and source/scratch fingerprints, rechecks plan/action decision, claims and begins one existing owner attempt with unchanged budgets. Calls companion spend and verifies durable readback **before** invoking the immutable helper.
5. Executor borrows the original writer, authentic controller performs fixed bounded fingerprint validation, and executor dispatches the exact normalized git/pip tuple in Docker. There is no action substitution or extra argv. Existing lifecycle launch tracking/retained container identity and cancellation remain active. No concurrent reader/test command can mutate shared scratch during this interval.
6. Classify consequential result **before** calling outcomeRecovery.record. `normalized` alone is insufficient. Timeout, cancellation, thrown cleanup/transport error, missing postverify, invalid helper proof, nonzero exit with potentially partial effect, and any source/scratch drift are **uncertain**. Do not settle these as observed complete. Existing generic commands keep their diagnostic behavior.
7. Exit 0, no timeout/error, real fixed postverification and current identity/fence/source checks are all required for verified-effect. Write/read back companion verified observation under strict task lock, then call existing createCommandOutcomeReceipt/recordOutcome using actual process result and verified effect reference. Only observed+settled plus companion verified effect can report completion.
8. If companion observation or canonical outcome persistence fails, retain writer/outcome keeper and charge, expose uncertainty, prohibit replay. No reset of task/run or ledgers. An explicitly verified **no effect** failure could use a later supported owner reconciliation path; T031 must not invent one to release the hold.

## Commit postverification tied to repaired source

- Source export has `canonicalRevision`, admitted source manifest, file modes/content digests and configured omissions (secrets/.git). Fingerprint and presentation record these exact values.
- Host creates clean Git config: no global/system config, no hooks/filters/submodules/alternates/external gitdir/replace refs; bounded fixed identity/message; no credential env. Git's internal .git stays host/helper-private.
- Before commit, staged tree paths/content must equal the admitted repaired manifest exactly, plus only explicitly documented export metadata (prefer none). Record parent HEAD and expected staged tree hash.
- The exact normalized `git commit` executes once. Fixed helper postverifies HEAD has expected parent, exact message, and exact Git tree matching staged/repaired source digest; independently enumerate `git ls-tree -r` plus blob bytes in that trusted helper. Exit 0 without this match is uncertain, not pass.
- Real test first applies an actual approved patch through the existing production patch receiver, verifies its settled new revision, then exports/commits it. Assert the committed blob contains that repaired content and excludes the pre-repair content.

## Package upgrade with an actual active consumer

- Host-owned package registry chooses digest-pinned image wheel v1/v2, never sdist/script/URL. The exact normalized pip command installs offline into a **new staging** environment under scratch using pip --isolated --no-index --no-deps --no-compile; installation output alone is not effect completion.
- Fixed consumer API resolves `scratch/uc05-packages/active.json`, a closed pointer to one task-owned fully verified environment and its hash/version; validates contained no-link target before importing the expected module in isolated Python. Normal subsequent consumer actions use this resolver, not arbitrary PYTHONPATH.
- Upgrade reads/pins active pointer v1 and v1 digest in consent. Helper installs v2 in staging, verifies expected version/content via this same trusted importer, then atomically renames the new active pointer to v2. Any pointer/environment drift before switch refuses/uncertain according to whether effect may already have happened.
- Postverification invokes the **actual consumer via active pointer**, observes v2 value/version, and verifies active pointer no longer selects v1; the old immutable environment may remain retained for evidence. A second unused v2 directory never passes.
- Atomic pointer switch after possible installation is consequential; crash at install/switch/postverify is spent/uncertain with no replay. A read-only fresh-process inspection may prove current selected environment, but cannot itself manufacture owner settlement authority.

## Push postverification

Source HEAD is the verified repaired-source artifact commit; trusted remote ID maps to one host-created task-local bare repository. Protected destination is refused before prompt regardless of approval. No network protocols, force/mirror/delete/implicit branch/config hooks. Fixed refspec HEAD:refs/heads/<admitted feature> only. Bind old destination ref and source HEAD before effect; postverify only intended remote ref equals expected HEAD and protected/all unrelated refs unchanged. Missing/ref mismatch is uncertain even if git exited 0.

## Required actual kill/restart acceptance (new operation family)

Use separate fixture tasks/artifacts for commit, push and package upgrade. Launch a real child host process with existing production real owners, Docker lifecycle and consequential producer, not a test driver synthesizing receipts. Failpoint is an injected **observation-only** hook at the actual receiver seam after the git/pip effect and fixed postverification (including package pointer switch) have physically occurred but **before** companion verified-effect / canonical recordOutcome persistence. Parent receives a bounded signal, verifies external effect independently, then OS SIGKILLs that child.

Fresh distinct PID performs existing workspace successor recovery with definite predecessor death, same task/run/workspace/image/volume IDs and charged ledgers. Assert spent-intent remains, prior durable attempt/open outcome remains unresolved, no command/claim/attempt replay occurs, and:

- commit: HEAD/count and repaired blob remain exactly one new commit;
- push: one intended ref update retained, no protected/extra ref update;
- upgrade: active consumer imports v2 if switch occurred (or recorded pre-switch v1 if killed earlier), no second installation/switch;
- fresh execute returns uncertain/blocked, never automatically repeats or reports fabricated completion;
- approved decision/history/operator identity retained; budgets do not reset/refund; new run cannot erase old operation;
- after fully successful settled execution, kill/restart and execute the same operation again: retained verified result only or duplicate refusal; no new claim/attempt/effect.

Also kill after spend-before-inner-command and after canonical settlement-before-companion-link to exercise conservative uncertainty and safe metadata-only linkage repair. Same-process object reconstruction is insufficient.

## Revised exact source ownership additions

The exact owned implementation paths are enumerated in T031 of tasks.md. In particular, include:

- src/foundation/repository-claim-lifecycle.ts — operation-aware writer fence;
- src/foundation/docker-workspace-manager.ts — private borrower issuance/validation;
- src/foundation/docker-workspace-activity.ts only if borrower custody requires a helper change; avoid weakening original lease release;
- src/persistence/adapters/consequential-operation-store.ts and consequential-operation-records.ts — strict-task-locked companion state;
- src/persistence/adapters/state-port-v02.ts / state-port-v02-storage.ts only for bounded companion construction/access, not new canonical StatePort signatures;
- tests/runtime/approvals/consequential-restart.test.ts and support/consequential-child.ts — actual kill/fresh-PID fixtures;
- docker/approval/consequential.py — immutable built-image helper and active consumer resolver;
- docker/approval/Dockerfile and harmless wheel fixture build inputs — digest-pinned image assets.

No complete implementation claim is justified until these source changes, real image, actual postverification and source/emitted restart cases exist. A smaller implementation may honestly deliver policy/approval-only behavior while leaving T031 open; it must not relabel controlled callbacks as real execution.


## Trusted risk presentation and actual package consumer

The real host-issued operation producer derives a conservative fixed HIGH risk level for install/upgrade, commit and push. The model, source tree and user-supplied display strings cannot override it. Include `Risk: HIGH` and concrete operation consequences in the existing consequences presentation element before request creation; the existing presentation digest binds that element. Source/emitted actual prepare/admit/show/inspect witnesses assert this level for each family and reject any caller attempt to supply risk authority or hide/rewrite inspected operation details. A fixture-supplied label is not sufficient evidence.

The active package consumer is a task-bound runtime capability, exposed through the bound producer rather than only through an eval verification script. It imports the managed environment selected by the trusted active pointer under current workspace custody. It must observe v1 before approval and v2 after successful upgrade, retaining v1 while pending/rejected. Do not claim ordinary pytest commands use this environment without explicitly wiring their trusted immutable environment at the same runtime boundary and adding the corresponding real pytest import witness. Loader-hook strings from task data remain forbidden. The initial capability may explicitly expose this managed consumer instead of changing existing pytest semantics; its UI/output must name that limitation.


## Teacher prompt risk coverage across existing admissions

The teacher rubric requires an explicit risk level for every approval-required proposal. Extend T031 ownership to `src/runtime/real-tier-command-admission.ts`, `src/runtime/real-tier-patch-gate.ts` and `src/runtime/real-tier-plan-approval.ts` and `src/runtime/real-tier-plan-context.ts` (the durable post-patch Verify-plan projection). Their existing trusted consequences strings prepend the conservative fixed `Risk: HIGH.` label; original action, necessity, paths, exact command/diff, verification and binding checks remain intact. This is producer-owned presentation, not a new field or permission. Both initial AwaitPlan and post-patch Verify plan views, plus actual deletion and nonallowlisted-command views must assert the label and preserve exact inspect/presentation digests alongside the new consequential families.

History presentation keeps its existing finite aggregate limits. Large task histories may be safely unavailable through aggregate CLI projection; do not raise, prune or reset those limits for acceptance. Verify every decision through bounded authentic owner records/per-decision views, retaining linked request/action, operator, timestamp and decision evidence. Distinguish an unavailable aggregate projection from missing durable audit or executed success.

## Private registry decomposition

The bounded import-cycle repair adds `src/foundation/consequential-command-registry.ts` as private host module plumbing. It owns the existing single-instance capability/admission/plan WeakMaps and unchanged lifecycle checks, using type-only references to concrete collaborators. The supported factory in `consequential-command.ts` retains genuine manager/controller/store authentication and exact finite-action validation before internal insertion. Only that factory imports the internal registrar; low-level consumers import the leaf checks. This decomposition adds no supported issuance API, model authority, callback authority or execution capability.
