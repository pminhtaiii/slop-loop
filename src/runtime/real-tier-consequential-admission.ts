/** Opt-in task-bound finite consequential producer. Human decisions remain in ApprovalService/CLI. */
import { randomUUID } from 'node:crypto';
import { computeActionDigest, computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import type { BugTask, TaskState, RunCommandAction, RepositoryAdmissionContextV02, ExecutionGuardV02, RepositoryCommandResultV02 } from '../contracts/foundation/uc03.ts';
import { validateRepositoryExecutionReceiptV02 } from '../contracts/foundation/uc03/v02/attempt.ts';
import type { RealTierAssembly } from './real-tier-assembly.ts';
import type { RealTierBoundOwners } from './real-tier-owners.ts';
import type { HostActionContext } from './host-action-context.ts';
import { currentAuthority } from './real-tier-admissions.ts';
import { repositoryActionDecision } from './real-tier-patch-gate.ts';
import {
  admitCommandView,
  approvedPlanApprovalContext,
  approvedPlanBindingDigest,
  approvedPlanFacts,
  buildCommandAdmissionContext,
  evaluationReceiptBody,
  executorIdentityOf,
  type AdmittedCommandView,
} from './real-tier-verify-admission.ts';
import { finiteConsequentialAction, type ConsequentialIntent, type ConsequentialHostPolicy } from '../foundation/consequential-command-scripts.ts';
import { issueConsequentialCapability, bindConsequentialAdmission, type ConsequentialCapability, type ConsequentialStage } from '../foundation/consequential-command.ts';
import {
  isConsequentialMeasurement,
  isManagedPackageObservation,
  type ManagedPackageObservation,
  type ConsequentialOperation,
  type ConsequentialMeasurement,
} from '../persistence/adapters/consequential-operation-records.ts';

export interface ConsequentialConfiguration {
  readonly policy: ConsequentialHostPolicy;
  /** Observation-only host seam for interruption evidence; never executes an operation itself. */
  readonly onStage?: ((stage: ConsequentialStage) => Promise<void>) | undefined;
}
export interface ConsequentialRefusal {
  readonly outcome: 'refused';
  readonly reason: string;
}
export interface PreparedConsequentialOperation {
  readonly outcome: 'prepared';
  readonly operationId: string;
  readonly action: RunCommandAction;
  readonly measurement: ConsequentialMeasurement;
  readonly risk: 'HIGH';
  readonly limitation: string;
}
export interface ConsequentialCommands {
  prepare(intent: ConsequentialIntent, state: TaskState): Promise<PreparedConsequentialOperation | ConsequentialRefusal>;
  admit(operationId: string, state: TaskState): Promise<{ outcome: 'pending-approval'; decisionId: string } | { outcome: 'admitted' } | ConsequentialRefusal>;
  execute(operationId: string, state: TaskState): Promise<RepositoryCommandResultV02 | ConsequentialRefusal>;
  consume(state: TaskState): Promise<ManagedPackageObservation | ConsequentialRefusal>;
}
const refused = (reason: string): ConsequentialRefusal => ({ outcome: 'refused', reason });
const boundProducers = new WeakMap<RealTierAssembly, Map<string, { digest: string; commands: ConsequentialCommands }>>();
/** Only a producer created by the actual task binding is discoverable through the host assembly. */
export function boundConsequentialCommands(assembly: RealTierAssembly, taskId: string): ConsequentialCommands | undefined {
  return boundProducers.get(assembly)?.get(taskId)?.commands;
}

export function createConsequentialCommands(
  assembly: RealTierAssembly,
  task: BugTask,
  owners: RealTierBoundOwners,
  guard: ExecutionGuardV02,
  configuration: ConsequentialConfiguration,
): ConsequentialCommands {
  const existing = boundProducers.get(assembly)?.get(task.taskId);
  if (existing) {
    if (existing.digest !== computeCanonicalSha256(task)) throw new Error('CONSEQUENTIAL_TASK_CONFLICT');
    return existing.commands;
  }
  const policy = structuredClone(configuration.policy);
  const store = owners.statePort.consequentialOperations();
  let retainedView: AdmittedCommandView | undefined;
  const operations = new Map<
    string,
    { operation: ConsequentialOperation; capability: ConsequentialCapability; view: AdmittedCommandView; context?: RepositoryAdmissionContextV02; requested?: boolean }
  >();
  const fresh = async (state: TaskState): Promise<boolean> => {
    const current = await owners.statePort.loadTask(task.taskId);
    return (
      state.taskId === task.taskId &&
      state.workspaceId === current?.workspaceId &&
      computeCanonicalSha256(current) === computeCanonicalSha256(state) &&
      ['Patch', 'Repair', 'Verify'].includes(state.node)
    );
  };
  const prepare: ConsequentialCommands['prepare'] = async (intent, state) => {
    if (!(await fresh(state))) return refused('current-task-required');
    const operationId = `op-${randomUUID()}`;
    const finite = finiteConsequentialAction(intent, policy, operationId);
    if (!finite) return refused('finite-intent-required');
    const plan = state.plan;
    const decisionRef = plan?.decisionRef;
    const planDigest = decisionRef && approvedPlanBindingDigest(task, state, decisionRef);
    const owner = await currentAuthority(owners.statePort, state);
    if (!plan || !decisionRef || !planDigest || !owner || !(await owners.statePort.planDecisionIsApproved(decisionRef, approvedPlanApprovalContext(task, state, owner, plan, decisionRef))))
      return refused('approved-current-plan-required');
    if (owners.statePort.readControlHead(task.taskId)?.mode !== 'runnable') return refused('task-held');
    if (
      intent.kind === 'git-commit' &&
      !(await owners.statePort.readSettledPatchAncestry({ taskId: state.taskId, runId: state.runId, resultingRepositoryRevisionDigest: state.repositoryRevisionDigest }))
    )
      return refused('settled-repaired-source-required');
    const view =
      retainedView?.view.canonicalRevisionDigest === state.repositoryRevisionDigest && computeCanonicalSha256(retainedView.executor) === computeCanonicalSha256(executorIdentityOf(assembly))
        ? retainedView
        : await admitCommandView(assembly, state, task.requiredChecks[0]?.argv.find(p => p.endsWith('.py')) ?? '');
    if (!view) return refused('measured-source-required');
    retainedView = view;
    const measured = await assembly.workspaceManager.within(state.workspaceId, 'consequential-prepare', undefined, async scope => {
      const lease = await assembly.workspaceManager.acquireWriteLease(state.workspaceId, state.repositoryRevisionDigest, scope);
      try {
        if (assembly.workspaceManager.getActiveCommandView(state.workspaceId)?.viewDigest !== view.view.viewDigest) throw new Error('CONSEQUENTIAL_VIEW_DRIFT');
        const value = await assembly.controller.consequentialHelper(view.view, 'prepare', finite.data, scope);
        if (!isConsequentialMeasurement(value)) throw new Error('CONSEQUENTIAL_PREPARATION_INVALID');
        const remoteRefs = finite.data.kind === 'git-push' ? ((await assembly.controller.consequentialHelper(view.view, 'refs', finite.data, scope)) as Record<string, string>) : undefined;
        return { value, remoteRefs };
      } finally {
        await lease.release();
      }
    });
    if (!(await fresh(state))) return refused('task-drift');
    if (intent.kind === 'git-commit' && measured.value.paths.length > 32) return refused('presentation-target-limit');
    const operation: ConsequentialOperation = {
      schemaVersion: 1,
      operationId,
      taskId: state.taskId,
      runId: state.runId,
      workspaceId: state.workspaceId,
      repositoryId: state.repositoryId,
      scratchIdentity: view.view.scratchIdentity,
      imageDigest: assembly.profile.image.imageId,
      kind: intent.kind,
      action: finite.action,
      actionDigest: computeActionDigest(finite.action),
      sourceRevision: state.repositoryRevisionDigest,
      expected: measured.value,
      targetIdentity: finite.target,
      policyPlanDigest: planDigest,
      recipientIncarnation: view.executor.processIncarnation,
      recipientGeneration: view.executor.fencingGeneration,
    };
    await store.prepare(operation);
    const capability = issueConsequentialCapability(
      {
        manager: assembly.workspaceManager,
        controller: assembly.controller,
        operation,
        store,
        view: view.view,
        data: { ...finite.data, ...(measured.remoteRefs ? { remoteRefs: measured.remoteRefs } : {}) },
        onStage: configuration.onStage,
      },
      intent,
      policy,
    );
    operations.set(operationId, { operation, capability, view });
    return { outcome: 'prepared', operationId, action: structuredClone(operation.action), measurement: structuredClone(measured.value), risk: 'HIGH', limitation: finite.target };
  };
  const admit: ConsequentialCommands['admit'] = async (id, state) => {
    const entry = operations.get(id);
    if (!entry || !(await fresh(state))) return refused('operation-current-task-required');
    const record = await store.loadForRecovery(id);
    if (record.spent) return refused('operation-spent');
    const listed = await owners.approvalService.list(task.taskId);
    if (listed.control.mode === 'waiting') return listed.control.pendingDecisionId === id ? { outcome: 'pending-approval', decisionId: id } : refused('task-held');
    if (listed.control.mode !== 'runnable') return refused('task-held');
    const { operation, capability } = entry;
    if (state.repositoryRevisionDigest !== operation.sourceRevision) return refused('source-drift');
    const owner = await currentAuthority(owners.statePort, state);
    const plan = state.plan;
    const decisionRef = plan?.decisionRef;
    if (
      !owner ||
      !plan ||
      !decisionRef ||
      approvedPlanBindingDigest(task, state, decisionRef) !== operation.policyPlanDigest ||
      !(await owners.statePort.planDecisionIsApproved(decisionRef, approvedPlanApprovalContext(task, state, owner, plan, decisionRef)))
    )
      return refused('current-plan-required');
    const source = owners.contextSource as Partial<HostActionContext>;
    if (!source.register) return refused('trusted-presentation-required');
    const facts = approvedPlanFacts(task, state, plan, decisionRef, owner, operation.policyPlanDigest, operation.action);
    await source.register({
      action: operation.action,
      facts,
      elements: {
        action: `${operation.action.executable} ${operation.action.argv.join(' ')}`,
        necessity: plan.strategy,
        targets:
          operation.kind === 'git-commit'
            ? [...operation.expected.paths]
            : operation.kind === 'install-package'
              ? [`uc05/packages/${id}`, 'uc05/packages/active.json']
              : [`uc05/remote.git/refs/heads/${operation.action.argv[2]?.slice('HEAD:refs/heads/'.length)}`],
        consequences: `Risk: HIGH. ${operation.kind === 'install-package' ? `Active consumer ${operation.expected.version || 'none'} (${operation.expected.activeDigest}); install ${operation.action.argv.at(-1)} and atomically activate its verified target. Ordinary pytest remains unchanged.` : operation.kind === 'git-commit' ? 'Create one exported Git commit of the admitted repaired source tree; the contributor repository is unchanged.' : `Update ${operation.targetIdentity}; no public network publication.`} Fingerprint ${operation.expected.fingerprint}.`,
        verificationStatus: `Source ${operation.sourceRevision}; artifact HEAD ${operation.expected.head || 'none'}; staged tree ${operation.expected.tree}; ${operation.expected.diff}; operation has not executed`,
      },
    });
    const evaluation = await owners.approvalService.evaluatePolicy(operation.action, {
      planApplicability: 'approved-plan',
      planBindingDigest: operation.policyPlanDigest,
      planDecisionRef: decisionRef,
    });
    if (evaluation.result !== 'APPROVAL_REQUIRED') return refused('explicit-action-approval-required');
    const resolved = entry.requested ? await owners.approvalService.resolve(id) : undefined;
    if (resolved?.status !== 'approved') {
      if (resolved?.status === 'rejected' || resolved?.status === 'stale') return refused('fresh-operation-required');
      const pending = await owners.approvalService.requestDecision({
        decisionId: id,
        actionKind: 'action',
        normalizedActionDigest: operation.actionDigest,
        taskId: task.taskId,
        workspaceId: state.workspaceId,
        repositoryRevisionDigest: state.repositoryRevisionDigest,
        policyId: facts.policyIdentity.policyId,
        policyVersion: facts.policyIdentity.policyVersion,
        status: 'pending',
      });
      entry.requested = true;
      return pending.status === 'pending' ? { outcome: 'pending-approval', decisionId: pending.decisionId } : refused('approval-unavailable');
    }
    if (!(await owners.approvalService.validateBinding(resolved))) return refused('approval-stale');
    const actionDecision = repositoryActionDecision(await owners.approvalService.issueActionDecision(id, evaluation.receiptId));
    const active = await assembly.workspaceManager.within(state.workspaceId, 'admission-metadata', undefined, async () => assembly.workspaceManager.getActiveCommandView(state.workspaceId));
    const view = entry.view;
    if (
      !active ||
      active.viewDigest !== view.view.viewDigest ||
      active.canonicalRevisionDigest !== operation.sourceRevision ||
      view.view.scratchIdentity !== operation.scratchIdentity ||
      computeCanonicalSha256(executorIdentityOf(assembly)) !== computeCanonicalSha256(view.executor)
    )
      return refused('view-drift');
    const context = buildCommandAdmissionContext({
      task,
      state,
      action: operation.action,
      owner,
      plan,
      planBindingDigest: operation.policyPlanDigest,
      decisionRef,
      view,
      evaluationBody: evaluationReceiptBody(evaluation),
      actionDecision,
    });
    await store.bindDecision(id, context);
    bindConsequentialAdmission(capability, context);
    entry.context = context;
    return { outcome: 'admitted' };
  };
  const commands: ConsequentialCommands = Object.freeze({
    prepare,
    admit,
    execute: async (id: string, state: TaskState) => {
      const record = await store.loadForRecovery(id).catch(() => null);
      if (!record) return refused('operation-record-unavailable');
      if (record.spent) return refused(record.phase === 'settled' ? 'operation-already-complete' : 'operation-uncertain');
      const entry = operations.get(id);
      if (!entry?.context || !(await fresh(state))) return refused('admission-required');
      try {
        const guarded = await guard.validateAndExecute(entry.operation.action, state, entry.context);
        if (guarded.outcome !== 'success') return refused('operation-uncertain');
        const value = guarded.result;
        if (
          typeof value !== 'object' ||
          value === null ||
          !('exitCode' in value) ||
          typeof value.exitCode !== 'number' ||
          !Number.isSafeInteger(value.exitCode) ||
          value.exitCode !== 0 ||
          !('stdout' in value) ||
          typeof value.stdout !== 'string' ||
          !('stderr' in value) ||
          typeof value.stderr !== 'string' ||
          !('executionReceipt' in value)
        )
          return refused('operation-unverified');
        const validated = validateRepositoryExecutionReceiptV02(value.executionReceipt, entry.context);
        const settled = await store.loadForRecovery(id);
        if (!validated.ok || settled.phase !== 'settled' || settled.outcomeReceiptId !== validated.value.outcome.receiptId) return refused('operation-unverified');
        return { exitCode: value.exitCode, stdout: value.stdout, stderr: value.stderr, executionReceipt: validated.value };
      } catch {
        return refused('operation-uncertain');
      }
    },
    consume: async (state: TaskState) => {
      if (!(await fresh(state)) || owners.statePort.readControlHead(task.taskId)?.mode !== 'runnable') return refused('task-held');
      return assembly.workspaceManager.within(state.workspaceId, 'consequential-consumer', undefined, async scope => {
        const lease = await assembly.workspaceManager.acquireReadLease(state.workspaceId, state.repositoryRevisionDigest, scope);
        try {
          const view = assembly.workspaceManager.getActiveCommandView(state.workspaceId);
          if (!view) return refused('view-required');
          const output = await assembly.controller.consequentialHelper(view, 'consume', { operationId: 'consumer', kind: 'install-package' }, scope);
          return isManagedPackageObservation(output) ? output : refused('consumer-unverified');
        } finally {
          await lease.release();
        }
      });
    },
  });
  const registry = boundProducers.get(assembly) ?? new Map();
  registry.set(task.taskId, { digest: computeCanonicalSha256(task), commands });
  boundProducers.set(assembly, registry);
  return commands;
}
