import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { journalSnapshotV02 } from '../../../../src/approvals/control-v02.ts';
import { computeActionDigest, computeCanonicalSha256, computeCheckSetDigest, type FixPlan } from '../../../../src/contracts/foundation/uc03.ts';
import { createGuardedReadCapability } from '../../../../src/foundation/guarded-read-capability.ts';
import { WorkspaceFilesystemPort } from '../../../../src/foundation/host-filesystem-port.ts';
import { DurableApprovalStore } from '../../../../src/persistence/adapters/approval-store-adapter.ts';
import { createHostActionContext, type HostActionContext } from '../../../../src/runtime/host-action-context.ts';
import { createRealTierOwners, realTierApprovalProfile } from '../../../../src/runtime/real-tier-owners.ts';
import { realTierPlanApproval } from '../../../../src/runtime/real-tier-plan-approval.ts';
import { seedTaskState } from '../../../../src/runtime/real-tier-task-seed.ts';
import { createTestBugTask } from '../uc03/state-fixtures.ts';
export const profileVersion = 'uc05-local-v1';
export const marker = 'def answer():\n    return 42\n';
const path = 'answer.py';
export const operator = { actorId: 'host-operator', channelRef: 'host-console', provenance: 'real' as const };

export interface Runtime {
  readonly owners: ReturnType<ReturnType<typeof createRealTierOwners>['taskOwners']>;
  readonly store: DurableApprovalStore;
  readonly durable: ReturnType<typeof createRealTierOwners>['store'];
  readonly task: ReturnType<typeof createTestBugTask>;
  readonly filesystem: WorkspaceFilesystemPort;
  readonly identity: { readonly taskId: string; readonly workspaceId: string; readonly repositoryId: string };
  readonly runId: string;
  readonly targetPath: string;
  readonly decisionId: string;
}

export interface RuntimeObservation {
  readonly control: Awaited<ReturnType<Runtime['owners']['approvalService']['list']>>['control'];
  readonly journal: NonNullable<ReturnType<typeof journalSnapshotV02>>;
  readonly stateDigest: string;
  readonly budgets: NonNullable<Awaited<ReturnType<Runtime['owners']['statePort']['loadTask']>>>['budgetLedgers'];
  readonly repositoryDigest: string;
  readonly runId: string;
  readonly workspaceId: string;
  readonly request: NonNullable<ReturnType<DurableApprovalStore['readRequest']>['value']>;
  readonly resolutions: NonNullable<ReturnType<DurableApprovalStore['readHistory']>['value']>['resolutions'];
  readonly directions: NonNullable<ReturnType<DurableApprovalStore['readHistory']>['value']>['directions'];
  readonly events: NonNullable<ReturnType<DurableApprovalStore['readEvents']>['value']>;
}

export function runtime(root: string, taskId: string, initialize: boolean, targetPath = path, source = marker, onRegister?: (input: Parameters<HostActionContext['register']>[0]) => void): Runtime {
  const workspaceId = `workspace-${taskId}`;
  const runId = `run-${taskId}`;
  const task = createTestBugTask({ taskId });
  const repositoryRoot = join(root, workspaceId);
  if (initialize) {
    mkdirSync(repositoryRoot);
    writeFileSync(join(repositoryRoot, targetPath), source);
  }
  const filesystem = new WorkspaceFilesystemPort({ root: repositoryRoot });
  const policyIdentity = { policyId: task.configId, policyVersion: task.configVersion, configId: task.configId, configVersion: task.configVersion };
  const authorityRef = { ...policyIdentity, issuerKeyRef: 'uc05-restart-host', decisionAuthorityGeneration: 1 };
  const stateRoot = join(root, 'state');
  const host = createRealTierOwners({ stateRoot, revision: 'uc05-restart-fixture', approvalProfileVersion: profileVersion, operator });
  const identity = { taskId, workspaceId, repositoryId: task.repositoryId };
  const owners = host.taskOwners({
    ...identity,
    policyIdentity,
    authorityRef,
    createContext: () => {
      const context = createHostActionContext({ filesystem, workspaceId, repositoryId: task.repositoryId, policyIdentity, ttlMs: 60_000 });
      return {
        ...context,
        register: async (input: Parameters<HostActionContext['register']>[0]) => {
          const result = await context.register(input);
          onRegister?.(structuredClone(input));
          return result;
        },
      };
    },
  });
  const store = new DurableApprovalStore({ storageDir: join(stateRoot, 'approvals'), durableStore: host.store, profile: realTierApprovalProfile(profileVersion, policyIdentity), provenance: 'real' });
  return { owners, store, durable: host.store, task, filesystem, identity, runId, targetPath, decisionId: `plan-${taskId}` };
}

export async function seed(d: Runtime, held: boolean): Promise<void> {
  const revision = await d.filesystem.getCurrentRevisionDigest();
  const task = { ...d.task, initialRevisionDigest: revision };
  const initial = seedTaskState(task, { ...d.identity, runId: d.runId });
  if (!held) {
    await d.owners.statePort.transition(initial, 0);
    return;
  }
  const strategy = 'Preserve the bounded repository read fixture';
  const plan: FixPlan = {
    planVersion: 1,
    decisionRef: d.decisionId,
    diagnosis: 'Supplied restart fixture',
    suspectedCauseLocations: [d.targetPath],
    evidenceRefs: [revision],
    strategy,
    strategyDigest: computeCanonicalSha256(strategy),
    scopedChanges: [d.targetPath],
    checkSetDigest: computeCheckSetDigest(task.requiredChecks),
    baselineRef: revision,
  };
  await d.owners.statePort.transition({ ...initial, node: 'AwaitPlan', plan, activeDecisionId: d.decisionId, evidenceRefs: plan.evidenceRefs, nextAction: 'await-plan-approval' }, 0);
  const action = {
    actionId: d.decisionId,
    kind: 'approve_fix_plan' as const,
    planVersion: 1,
    strategyDigest: plan.strategyDigest,
    diagnosisEvidenceRefs: plan.evidenceRefs,
    checkSetDigest: plan.checkSetDigest,
  };
  const pending = await realTierPlanApproval(d.owners).requestDecision({
    taskId: d.identity.taskId,
    workspaceId: d.identity.workspaceId,
    decisionId: d.decisionId,
    actionKind: 'fix_plan',
    normalizedActionDigest: computeActionDigest(action),
    repositoryRevisionDigest: revision,
    policyId: task.configId,
    policyVersion: task.configVersion,
    planVersion: 1,
    strategyDigest: plan.strategyDigest,
    baselineRef: revision,
    evidenceRefs: plan.evidenceRefs,
    criteriaDigest: computeCanonicalSha256(task.acceptanceCriteria),
    checkSetDigest: plan.checkSetDigest,
    status: 'pending',
  });
  assert.equal(pending.status, 'pending');
}

export async function observation(d: Runtime, decisionId = d.decisionId): Promise<RuntimeObservation> {
  const id = d.identity.taskId;
  const state = await d.owners.statePort.loadTask(id);
  const journal = journalSnapshotV02(d.owners.statePort.getJournalSnapshot(id));
  const history = d.store.readHistory(id);
  const request = d.store.readRequest(decisionId);
  const events = d.store.readEvents(id);
  assert.ok(state && journal && history.value && request.value && events.value);
  assert.equal(history.safe.outcome, 'ok');
  assert.equal(request.safe.outcome, 'ok');
  assert.equal(events.safe.outcome, 'ok');
  const { control } = await d.owners.approvalService.list(id);
  if (control.mode !== 'runnable') assert.equal((await d.owners.readFence.observeReadControl()).readAllowed, false);
  return {
    control,
    journal,
    stateDigest: computeCanonicalSha256(state),
    budgets: state.budgetLedgers,
    repositoryDigest: await d.filesystem.getCurrentRevisionDigest(),
    runId: state.runId,
    workspaceId: state.workspaceId,
    request: request.value,
    resolutions: history.value.resolutions,
    directions: history.value.directions,
    events: events.value,
  };
}

export async function attemptRead(d: Runtime, onDispatch: () => void): Promise<Awaited<ReturnType<ReturnType<typeof createGuardedReadCapability>['mediateRead']>>> {
  const current = await d.owners.readFence.observeReadControl();
  const read = createGuardedReadCapability({
    ...d.identity,
    capabilityId: `read-${d.identity.taskId}`,
    expectedRevisionDigest: current.revisionDigest,
    policyDigest: current.policyDigest,
    bounds: { maxPathLength: 64, maxQueryLength: 64 },
    owner: d.owners.readFence,
    provenance: 'real',
  });
  return read.mediateRead({
    kind: 'read',
    targetPath: path,
    execute: () => {
      onDispatch();
      return d.filesystem.readTextFile(path, 1024);
    },
  });
}

export async function decide(d: Runtime, decisionId: string, choice: 'approve' | 'reject', responseKey: string): Promise<number> {
  const service = d.owners.approvalService;
  const view = await service.show(d.identity.taskId, decisionId);
  const result = await service.decide({
    taskId: d.identity.taskId,
    decisionId,
    taskVersion: view.control.version,
    requestVersion: view.presentation.requestVersion,
    presentationDigest: view.presentation.presentationDigest,
    decision: choice,
    responseKey,
  });
  assert.equal(result.outcome, 'ok');
  return view.control.version;
}
