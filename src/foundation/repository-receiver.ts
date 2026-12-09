import { withinRepositoryWorkspace } from './repository-read.ts';
import type { CheckDefinition, CheckResult } from '../contracts/foundation/uc03.ts';
import { isApprovedPlanPatchV02, validateAttemptReceiptV02 } from '../contracts/foundation/uc03/v02/attempt.ts';
import type {
  RepositoryCommandResultV02,
  RepositoryExecutionReceiptV02,
  AttemptReceiptV02,
  ClaimReceiptV02,
  ExecutorIdentityV02,
  ReconciliationResultV02,
  RepositoryAdmissionContextV02,
  StatePortV02,
} from '../contracts/foundation/uc03/v02/ports.ts';
import type { ControlledRepositoryToolsOptions, RepositoryAttemptStartRecoveryResultV02 } from './repository-types.ts';
import type { ExecutionLimits, RunCommandAction } from '../contracts/foundation/uc03/v01/types.ts';
import { dockerCommandView } from './repository-admission.ts';
import { assertCurrentCommandFenceV02, matchesRepositoryAttemptV02, matchesRepositoryIdentityV02, validateRepositoryClaimV02 } from './repository-claim-lifecycle.ts';
import type { DockerWorkspaceManager, StructuredCommandExecutor, StructuredExecutionResult } from './docker-workspace.ts';
import { bindCheckToAdmission, bindCommandToAdmission, commandExecutionLimits, snapshotRepositoryAdmission } from './repository-admission.ts';
import { ClaimClosurePendingError, RepositoryAttemptStartPendingError, RepositoryClaimLifecycleV02 } from './repository-claim-lifecycle.ts';
import { createCommandOutcomeReceipt, normalizeCommandResult, RepositoryOutcomeRecoveryV02 } from './repository-command-outcome.ts';
import { RepositoryAttemptStartRecoveryV02 } from './repository-attempt-start-recovery.ts';

const noopCallback = (): void => undefined;

export class CommandOutcomePendingError extends Error {
  readonly attemptId: string;

  constructor(attemptId: string) {
    super(`COMMAND_OUTCOME_PENDING: Command attempt '${attemptId}' is held for UC-04 settlement or recovery`);
    this.name = 'CommandOutcomePendingError';
    this.attemptId = attemptId;
  }
}

export async function beginRepositoryAttempt(
  statePort: StatePortV02,
  context: RepositoryAdmissionContextV02,
  executorIdentity: ExecutorIdentityV02,
  _isRepairPatch: boolean,
  beforeBeginAttempt: () => void,
): Promise<AttemptReceiptV02> {
  return (await beginRepositoryAttemptWithClaim(statePort, context, executorIdentity, _isRepairPatch, beforeBeginAttempt)).attempt;
}

/** The admission defines progression; retain the legacy flag. */
export async function beginRepositoryAttemptWithClaim(
  statePort: StatePortV02,
  context: RepositoryAdmissionContextV02,
  executorIdentity: ExecutorIdentityV02,
  _isRepairPatch: boolean,
  beforeBeginAttempt: () => void,
  onClaim: (claim: ClaimReceiptV02) => void | Promise<void> = noopCallback,
  onBeginAttempt: () => void = noopCallback,
): Promise<{ readonly claim: ClaimReceiptV02; readonly attempt: AttemptReceiptV02 }> {
  const claimInput: unknown = await statePort.claim(context);
  const claim = validateRepositoryClaimV02(claimInput, context);
  if (!claim) throw new Error('CLAIM_DENIED: StatePort returned a mismatched repository claim');

  await onClaim(claim);
  beforeBeginAttempt();
  onBeginAttempt();
  const attemptInput: unknown = await statePort.beginAttempt(claim.claimId, executorIdentity);
  const result = validateAttemptReceiptV02(attemptInput, {
    expectedTaskId: context.taskId,
    expectedClaimId: claim.claimId,
    isRepairPatch: isApprovedPlanPatchV02(context),
  });
  if (!result.ok || !matchesRepositoryAttemptV02(result.value, claim, executorIdentity)) {
    throw new Error('BEGIN_ATTEMPT_DENIED: StatePort returned a mismatched attempt receipt');
  }
  return { claim, attempt: attemptInput as AttemptReceiptV02 };
}

export { assertCurrentPatchFence } from './docker-workspace-activity.ts';

export interface PatchReceiverResult {
  readonly applied: boolean;
  readonly newRevisionDigest: string;
}

export function isPatchReceiverResult(input: unknown): input is PatchReceiverResult {
  if (!isPlainRecord(input) || Object.keys(input).length !== 2 || !Object.hasOwn(input, 'applied') || !Object.hasOwn(input, 'newRevisionDigest')) return false;
  return typeof input['applied'] === 'boolean' && typeof input['newRevisionDigest'] === 'string' && /^sha256:[a-f0-9]{64}$/u.test(input['newRevisionDigest']);
}

interface AdmittedCommandOptions {
  readonly manager: DockerWorkspaceManager;
  readonly commandExecutor: StructuredCommandExecutor;
  readonly statePort: StatePortV02;
  readonly context: RepositoryAdmissionContextV02;
  readonly action: RunCommandAction;
  readonly limits: ExecutionLimits;
  readonly adapterIdentity: string;
  readonly processIncarnation: string;
  readonly fencingGeneration: number;
  readonly claimLifecycle: RepositoryClaimLifecycleV02;
  readonly outcomeRecovery: RepositoryOutcomeRecoveryV02;
  readonly attemptStartRecovery: RepositoryAttemptStartRecoveryV02;
  readonly onCommandInFlight?: ControlledRepositoryToolsOptions['onCommandInFlight'];
  readonly onExecutionStarted?: ControlledRepositoryToolsOptions['onExecutionStarted'];
}

export function executeAdmittedCommand(options: AdmittedCommandOptions): Promise<StructuredExecutionResult & { readonly executionReceipt: RepositoryExecutionReceiptV02 }> {
  return options.manager.within(options.context.workspaceId, 'repository-command', undefined, () => executeWithin(options));
}

async function executeWithin(options: AdmittedCommandOptions): Promise<StructuredExecutionResult & { readonly executionReceipt: RepositoryExecutionReceiptV02 }> {
  const { manager, commandExecutor, statePort, context, action } = options;
  const lease = await manager.acquireReadLease(context.workspaceId, context.canonicalRevision);
  let current: { readonly claim: ClaimReceiptV02; readonly attempt: AttemptReceiptV02 } | undefined;
  let claimed: ClaimReceiptV02 | undefined;
  let executorIdentity: ExecutorIdentityV02 | undefined;
  let attemptBeginStarted = false;
  let keepLease = false;
  try {
    const identity: ExecutorIdentityV02 = {
      adapterIdentity: commandExecutor.getAdapterIdentity(),
      processIncarnation: commandExecutor.getProcessIncarnation(),
      fencingGeneration: commandExecutor.getFencingGeneration(),
      payloadDigest: context.actionDigest,
    };
    executorIdentity = identity;
    assertCurrentCommandFenceV02(manager, commandExecutor, lease, context.workspaceId, identity, options.adapterIdentity, options.processIncarnation, options.fencingGeneration);

    const activeView = manager.getActiveCommandView(context.workspaceId);
    // Compare views in the manager's v0.1 representation.
    const admittedView = context.commandView ? dockerCommandView(context) : null;
    if (
      !activeView ||
      !admittedView ||
      activeView.viewId !== admittedView.viewId ||
      activeView.viewDigest !== admittedView.viewDigest ||
      activeView.canonicalRevisionDigest !== admittedView.canonicalRevisionDigest ||
      activeView.taskId !== admittedView.taskId ||
      activeView.workspaceId !== admittedView.workspaceId
    ) {
      throw new Error('STALE_COMMAND_VIEW: Active command view does not match the admitted view');
    }

    current = await beginRepositoryAttemptWithClaim(
      statePort,
      context,
      identity,
      false,
      () => assertCurrentCommandFenceV02(manager, commandExecutor, lease, context.workspaceId, identity, options.adapterIdentity, options.processIncarnation, options.fencingGeneration),
      claim => {
        claimed = claim;
      },
      () => {
        attemptBeginStarted = true;
      },
    );
    const abortController = options.onCommandInFlight ? new AbortController() : undefined;
    const unregisterInFlight = abortController
      ? options.onCommandInFlight?.({
          taskId: context.taskId,
          claimId: current.claim.claimId,
          attemptId: current.attempt.attemptId,
          cancel: () => {
            abortController.abort();
            return 'cancelled';
          },
        })
      : undefined;
    try {
      assertCurrentCommandFenceV02(manager, commandExecutor, lease, context.workspaceId, identity, options.adapterIdentity, options.processIncarnation, options.fencingGeneration);
      const result = await commandExecutor.execute({
        workspaceId: context.workspaceId,
        action,
        limits: options.limits,
        view: dockerCommandView(context),
        attempt: current.attempt,
        context,
        ...(abortController ? { signal: abortController.signal } : {}),
        ...(options.onExecutionStarted ? { onExecutionStarted: options.onExecutionStarted } : {}),
      });
      const normalized = normalizeCommandResult(result);
      const outcome = createCommandOutcomeReceipt(current.claim, current.attempt, context, normalized ? 'observed' : 'uncertain', normalized ?? undefined);
      const recorded = await options.outcomeRecovery.record(lease, context, current.claim, current.attempt, outcome);
      if (outcome.outcome === 'observed' && recorded.outcome === 'settled')
        return { ...result, executionReceipt: { claim: current.claim, attempt: current.attempt, outcome, settlement: recorded as typeof recorded & { readonly outcome: 'settled' } } };
      keepLease = true;
      throw new CommandOutcomePendingError(current.attempt.attemptId);
    } catch (error: unknown) {
      if (abortController?.signal.aborted && error instanceof Error && error.message.startsWith('COMMAND_CANCELLED:')) {
        throw error;
      }
      if (options.outcomeRecovery.hasPending(current.attempt.attemptId)) {
        keepLease = true;
        if (error instanceof CommandOutcomePendingError) throw error;
        throw new CommandOutcomePendingError(current.attempt.attemptId);
      }
      try {
        const uncertain = createCommandOutcomeReceipt(current.claim, current.attempt, context, 'uncertain');
        await options.outcomeRecovery.record(lease, context, current.claim, current.attempt, uncertain);
      } catch {
        // Uncertain execution or outcome settlement retains the lease.
      }
      keepLease = true;
      throw new CommandOutcomePendingError(current.attempt.attemptId);
    } finally {
      unregisterInFlight?.();
    }
  } catch (error: unknown) {
    if (!current && claimed) {
      if (attemptBeginStarted) {
        keepLease = true;
        if (!executorIdentity) throw new Error('ATTEMPT_START_RECOVERY_IDENTITY_MISSING: Attempt start has no captured executor identity');
        const recoveryId = options.attemptStartRecovery.register(lease, context, claimed, executorIdentity, false);
        throw new RepositoryAttemptStartPendingError(claimed.claimId, recoveryId);
      }
      const closed = await options.claimLifecycle.closeUnattemptedClaim(lease, context, claimed, {
        adapterIdentity: commandExecutor.getAdapterIdentity(),
        processIncarnation: commandExecutor.getProcessIncarnation(),
        fencingGeneration: lease.fencingGeneration,
        payloadDigest: context.actionDigest,
      });
      if (!closed) {
        keepLease = true;
        throw new ClaimClosurePendingError(claimed.claimId);
      }
    }
    throw error;
  } finally {
    if (!keepLease && (!claimed || !options.claimLifecycle.hasPending(claimed.claimId)) && (!current || !options.outcomeRecovery.hasPending(current.attempt.attemptId))) await lease.release();
  }
}

export function matchesAttemptIdentity(attempt: AttemptReceiptV02, expected: ExecutorIdentityV02): boolean {
  return matchesRepositoryIdentityV02(attempt.executorIdentity, expected);
}

export function matchesIdentity(actual: ExecutorIdentityV02, expected: ExecutorIdentityV02): boolean {
  return matchesRepositoryIdentityV02(actual, expected);
}

export class RepositoryCommandReceiver {
  private readonly options: ControlledRepositoryToolsOptions;
  private readonly claimLifecycle: RepositoryClaimLifecycleV02;
  private readonly outcomeRecovery: RepositoryOutcomeRecoveryV02;
  private readonly attemptStartRecovery: RepositoryAttemptStartRecoveryV02;
  private fencingGeneration: number;

  constructor(options: ControlledRepositoryToolsOptions) {
    this.options = options;
    this.claimLifecycle = new RepositoryClaimLifecycleV02(options.unattemptedClaimClosureHandoff);
    this.outcomeRecovery = new RepositoryOutcomeRecoveryV02(options);
    this.attemptStartRecovery = new RepositoryAttemptStartRecoveryV02({
      statePort: options.statePort,
      handoff: options.attemptStartRecoveryHandoff,
      outcomes: this.outcomeRecovery,
      createUncertainOutcome: (claim, attempt, context) => createCommandOutcomeReceipt(claim, attempt, context, 'uncertain'),
    });
    this.fencingGeneration = options.fencingGeneration ?? options.commandExecutor?.getFencingGeneration?.() ?? 0;
  }

  setFencingGeneration(generation: number): void {
    this.fencingGeneration = generation;
    this.options.commandExecutor?.setFencingGeneration(generation);
  }

  private requireCommandRuntime(kind: 'command' | 'test') {
    if (this.options.neutralStub) throw new Error('NEUTRAL_RECEIVER_STUB: Positive execution not implemented in T049 neutral stub');
    const { workspaceManager, statePort, commandExecutor, trustedCommandResourcePolicy } = this.options;
    const label = kind === 'command' ? 'command' : 'test';
    if (!workspaceManager) throw new Error(`WORKSPACE_GATE_REQUIRED: A workspace manager is required for ${label} execution`);
    if (!statePort) throw new Error('STATE_PORT_REQUIRED: StatePortV02 is required for repository receiver execution');
    if (!commandExecutor) throw new Error(`COMMAND_EXECUTOR_REQUIRED: StructuredCommandExecutor is required for ${kind === 'command' ? 'runCommand' : 'runTests'}`);
    if (!trustedCommandResourcePolicy) throw new Error('COMMAND_RESOURCE_POLICY_REQUIRED: Trusted finite command limits are required');
    if (!this.options.patchRecoveryHandoff) throw new Error('COMMAND_RECOVERY_REQUIRED: A typed UC-04 recovery handoff is required before command admission');
    this.claimLifecycle.requireClosureCapability();
    this.attemptStartRecovery.requireCapability();
    const adapterIdentity = this.options.adapterIdentity ?? commandExecutor.getAdapterIdentity?.() ?? '';
    const processIncarnation = this.options.processIncarnation ?? commandExecutor.getProcessIncarnation?.() ?? '';
    if (!adapterIdentity || !processIncarnation || !Number.isSafeInteger(this.fencingGeneration) || this.fencingGeneration <= 0) {
      throw new Error(`EXECUTOR_IDENTITY_REQUIRED: ${kind === 'command' ? 'Command' : 'Test'} execution requires a configured adapter incarnation and fencing generation`);
    }
    return { workspaceManager, statePort, commandExecutor, trustedCommandResourcePolicy, adapterIdentity, processIncarnation };
  }

  async runCommand(action: RunCommandAction, context?: RepositoryAdmissionContextV02): Promise<RepositoryCommandResultV02> {
    if (!context) throw new Error('NOT_IMPLEMENTED: runCommand without v0.2 context is not implemented in v0.1 compatibility slice');
    const admitted = bindCommandToAdmission(action, snapshotRepositoryAdmission(context, 'run_command'));
    const rt = this.requireCommandRuntime('command');
    const result = await withinRepositoryWorkspace(this.options, admitted.context.workspaceId, 'repository-command', () =>
      executeAdmittedCommand({
        manager: rt.workspaceManager,
        commandExecutor: rt.commandExecutor,
        statePort: rt.statePort,
        context: admitted.context,
        action: admitted.action,
        limits: commandExecutionLimits(admitted.context, rt.trustedCommandResourcePolicy),
        adapterIdentity: rt.adapterIdentity,
        processIncarnation: rt.processIncarnation,
        fencingGeneration: this.fencingGeneration,
        claimLifecycle: this.claimLifecycle,
        outcomeRecovery: this.outcomeRecovery,
        attemptStartRecovery: this.attemptStartRecovery,
        onCommandInFlight: this.options.onCommandInFlight,
        onExecutionStarted: this.options.onExecutionStarted,
      }),
    );
    if (result.timedOut || result.outcome === 'timeout') throw new Error('COMMAND_TIMED_OUT: Command did not complete within its admitted timeout');
    if (result.exitCode === null || result.outcome === 'error') throw new Error('COMMAND_EXIT_CODE_UNAVAILABLE: Command did not return an observed exit code');
    return { ...result, exitCode: result.exitCode };
  }

  async runTests(check: CheckDefinition, context?: RepositoryAdmissionContextV02): Promise<CheckResult> {
    if (!context) throw new Error('NOT_IMPLEMENTED: runTests without v0.2 context is not implemented in v0.1 compatibility slice');
    const admittedContext = snapshotRepositoryAdmission(context, 'run_command');
    const admittedCheck = bindCheckToAdmission(check, admittedContext);
    const admittedCommand = bindCommandToAdmission(admittedContext.action, admittedContext);
    const rt = this.requireCommandRuntime('test');
    const result = await withinRepositoryWorkspace(this.options, admittedContext.workspaceId, 'repository-command', () =>
      executeAdmittedCommand({
        manager: rt.workspaceManager,
        commandExecutor: rt.commandExecutor,
        statePort: rt.statePort,
        context: admittedContext,
        action: admittedCommand.action,
        limits: commandExecutionLimits(admittedContext, rt.trustedCommandResourcePolicy),
        adapterIdentity: rt.adapterIdentity,
        processIncarnation: rt.processIncarnation,
        fencingGeneration: this.fencingGeneration,
        claimLifecycle: this.claimLifecycle,
        outcomeRecovery: this.outcomeRecovery,
        attemptStartRecovery: this.attemptStartRecovery,
        onCommandInFlight: this.options.onCommandInFlight,
        onExecutionStarted: this.options.onExecutionStarted,
      }),
    );
    const outcome =
      result.timedOut || result.outcome === 'timeout'
        ? 'timeout'
        : result.exitCode === null || result.outcome === 'error'
          ? 'error'
          : result.outcome === 'success' && result.exitCode === 0
            ? 'pass'
            : 'fail';
    return {
      checkId: admittedCheck.checkId,
      outcome,
      outputExcerpt: result.stdout || result.stderr,
      durationMs: result.durationMs,
    };
  }

  recoverCommandOutcome(attemptId: string): Promise<ReconciliationResultV02> {
    if (this.outcomeRecovery.hasPending(attemptId)) return this.outcomeRecovery.recover(attemptId, 'run-command'); // Only the original pending entry may reconcile and release its lease.
    return withinRepositoryWorkspace(this.options, this.options.guardCapability.workspaceId, 'command-recovery', () => this.outcomeRecovery.recover(attemptId, 'run-command'));
  }

  recoverUnattemptedClaim(claimId: string): Promise<boolean> {
    if (this.claimLifecycle.hasPending(claimId)) return this.claimLifecycle.recoverUnattemptedClaim(claimId); // Only the original pending entry may reconcile and release its lease.
    return withinRepositoryWorkspace(this.options, this.options.guardCapability.workspaceId, 'claim-recovery', () => this.claimLifecycle.recoverUnattemptedClaim(claimId));
  }

  hasPendingAttemptStart(recoveryId: string): boolean {
    return this.attemptStartRecovery.hasPending(recoveryId);
  }

  recoverAttemptStart(recoveryId: string): Promise<RepositoryAttemptStartRecoveryResultV02> {
    if (this.attemptStartRecovery.hasPending(recoveryId)) return this.attemptStartRecovery.recover(recoveryId); // Only the original pending entry may reconcile and release its lease.
    return withinRepositoryWorkspace(this.options, this.options.guardCapability.workspaceId, 'attempt-recovery', () => this.attemptStartRecovery.recover(recoveryId));
  }
}

function isPlainRecord(input: unknown): input is Record<string, unknown> {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return false;
  const prototype = Object.getPrototypeOf(input);
  return prototype === Object.prototype || prototype === null;
}
