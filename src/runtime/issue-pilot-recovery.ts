/** Recovery is restricted to the authenticated classic issue host's one original, approved Verify pause. */
import { dirname, join } from 'node:path';
import { lstatSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { originalWorkspaceProvisioning } from '../foundation/docker-workspace-provisioning.ts';
import { DurableStore } from '../persistence/store.ts';
import { readEvents } from '../persistence/adapters/approval-events.ts';
import { readStoredHistory, readStoredTaskControl } from '../persistence/adapters/approval-types.ts';
import { DurableStatePortV02 } from '../persistence/adapters/state-port-v02.ts';
import { prepareVerificationApproval } from '../uc03/post-patch-verification-authority.ts';
import { inspectWorkingCopy, withWorkingCopyRecord } from './real-tier-working-copy.ts';
import { projectMilestones } from './evaluation-milestone-view.ts';
import { authenticatedOperator, checkpointDigest, openIssueCheckpoints, type IssueCheckpoint } from './issue-pilot-checkpoint.ts';
import { idOf, intOf, isObj, only } from './workspace-ui-repair-request.ts';
import type { ImportedIssue } from './issue-pilot.ts';
import type { ExperimentView } from './evaluation-service-types.ts';
import type { ExperimentOptions } from './issue-pilot-live-experiment.ts';
import type { RepairConfig } from './issue-pilot-repair.ts';

interface Approval {
  id: string;
  ref: string;
  task: number;
  control: number;
}
interface Result {
  message: string;
  details?: string;
  outcome?: string;
}
export interface PausedIssue {
  readonly taskId: string;
  readonly runId: string;
  readonly experimentId: string;
  readonly workspaceId: string;
  readonly ref: string;
  readonly taskVersion: number;
  readonly controlVersion: number;
  readonly version: number;
  readonly milestones: ReturnType<typeof projectMilestones>;
  readonly usage: ExperimentView['usage'];
  readonly submissionDigest: string;
  readonly budget: unknown;
  readonly receiptDigest: string | null;
}
function decoded(value: unknown): PausedIssue {
  if (!isObj(value)) throw Error('Invalid checkpoint');
  const taskId = idOf(value['taskId']),
    runId = idOf(value['runId']),
    experimentId = idOf(value['experimentId']),
    workspaceId = idOf(value['workspaceId']),
    ref = idOf(value['ref']);
  const taskVersion = intOf(value['taskVersion'], 1),
    controlVersion = intOf(value['controlVersion'], 0),
    version = intOf(value['version'], 1);
  const milestones = projectMilestones(value['milestones']),
    usage = value['usage'],
    submissionDigest = value['submissionDigest'];
  if (
    !taskId ||
    !runId ||
    !experimentId ||
    !workspaceId ||
    !ref ||
    !taskVersion ||
    controlVersion === undefined ||
    !version ||
    typeof submissionDigest !== 'string' ||
    !/^[a-f0-9]{64}$/u.test(submissionDigest) ||
    !milestones ||
    !milestones.some(m => m.kind === 'patch_applied' && m.outcome === 'success') ||
    JSON.stringify(milestones) !== JSON.stringify(value['milestones'])
  )
    throw Error('Checkpoint unavailable');
  if (usage !== null && (!isObj(usage) || typeof usage['tokensConsumed'] !== 'number' || !Number.isSafeInteger(usage['tokensConsumed']) || usage['tokensConsumed'] < 0 || usage['costUsd'] !== 0))
    throw Error('Unknown charge');
  return {
    taskId,
    runId,
    experimentId,
    workspaceId,
    ref,
    taskVersion,
    controlVersion,
    version,
    milestones,
    usage: usage === null ? null : { tokensConsumed: Number(usage['tokensConsumed']), costUsd: 0 },
    submissionDigest,
    budget: value['budget'],
    receiptDigest: typeof value['patch'] === 'string' ? checkpointDigest(value['patch']) : null,
  };
}

async function storeOf(options: ExperimentOptions) {
  const issued = await originalWorkspaceProvisioning(options.workspaceProvisioning);
  if (!issued || !lstatSync(issued.store, { throwIfNoEntry: false })?.isDirectory()) throw Error('Missing isolated store');
  return issued;
}

async function proofOf(options: ExperimentOptions, report: ImportedIssue, saved: PausedIssue, delivered: boolean): Promise<IssueCheckpoint> {
  const operatorDigest = authenticatedOperator.getStore();
  if (!operatorDigest || report.repositoryId !== options.repositoryId || report.revision !== options.revision) throw Error('Issue identity changed');
  const { store: root, containerId } = await storeOf(options);
  const store = new DurableStore(root);
  return withWorkingCopyRecord(store, saved.taskId, async record => {
    if (!record || record.ids.taskId !== saved.taskId || record.ids.runId !== saved.runId || record.ids.workspaceId !== saved.workspaceId) throw Error('Missing owner record');
    const observed = await inspectWorkingCopy(store, record, record.copyParent.path, record.retainedParent.path, 1048576);
    const state = observed.state;
    if (
      !state ||
      observed.recoveryRequired ||
      state.repositoryId !== options.repositoryId ||
      state.repositoryRevisionDigest === record.task.initialRevisionDigest ||
      state.node !== (delivered ? 'Deliver' : 'Verify') ||
      (delivered ? !state.latestReviewRef : state.stateVersion !== saved.taskVersion)
    )
      throw Error('Unsettled workspace');
    const approvals = join(dirname(root), 'approvals');
    const control = readStoredTaskControl(approvals, saved.taskId).value;
    const events = readEvents(approvals, saved.taskId).value;
    const accepted = events?.find(event => event.eventId === saved.ref);
    const history = readStoredHistory(approvals, saved.taskId).value;
    const resolution = history?.resolutions.find(row => row.eventId === saved.ref);
    const owner = new DurableStatePortV02({ store, taskId: saved.taskId });
    const patch = await owner.readSettledPatchAncestry({
      taskId: saved.taskId,
      runId: saved.runId,
      resultingRepositoryRevisionDigest: state.repositoryRevisionDigest,
    });
    // Until Verify actually resumes, the durable plan still points to the first approval.
    // Recompute the second decision from the settled patch under the current owner policy.
    const initial = patch?.originalTaskState.plan?.decisionRef;
    const snapshot = delivered ? null : await owner.readVerificationAuthoritySnapshot(saved.taskId);
    const decision = delivered ? state.plan?.decisionRef : snapshot && initial && prepareVerificationApproval(record.task, state, snapshot, initial)?.request.decisionId;
    if (
      !patch ||
      !control ||
      control.taskId !== saved.taskId ||
      resolution?.decision !== 'approved' ||
      resolution.decisionId !== accepted?.decisionId ||
      resolution.decisionId !== decision ||
      control.workspaceId !== saved.workspaceId ||
      control.repositoryId !== report.repositoryId ||
      (!delivered && (control.mode !== 'runnable' || control.version !== saved.controlVersion || control.outstandingClaimRefs.length)) ||
      accepted?.type !== 'human-resolution-recorded' ||
      accepted.taskId !== saved.taskId ||
      accepted.runId !== saved.runId ||
      accepted.outcome !== 'ok'
    )
      throw Error('Approval changed');
    return {
      operatorDigest,
      issueId: report.issueId,
      reportDigest: report.digest,
      revision: report.revision,
      taskId: saved.taskId,
      runId: saved.runId,
      workspaceId: saved.workspaceId,
      experimentId: saved.experimentId,
      taskVersion: state.stateVersion,
      controlVersion: control.version,
      diffDigest: checkpointDigest(JSON.stringify([record.task.initialRevisionDigest, state.repositoryRevisionDigest, patch.admissionContext.action])),
      workspaceDigest: checkpointDigest(JSON.stringify([record.bindingDigest, record.copy, record.baseline, containerId])),
      effectsDigest: checkpointDigest(JSON.stringify([state, control, events, history, patch, saved])),
    };
  });
}

export function issueRecovery(options: ExperimentOptions): ReturnType<typeof createRecovery> {
  return createRecovery(options);
}

function createRecovery(options: ExperimentOptions) {
  let pending: PausedIssue | undefined;
  let authority: IssueCheckpoint | undefined;
  const interrupted = { message: 'Repair recovery unavailable. Check owner state.' };
  return {
    async pause(report: ImportedIssue, view: ExperimentView, approval: Approval) {
      if (!view.milestones?.some(m => m.kind === 'patch_applied' && m.outcome === 'success')) return;
      const saved = decoded({
        taskId: view.taskId,
        runId: view.runId,
        experimentId: view.id,
        workspaceId: view.workspaceId,
        version: view.version,
        taskVersion: approval.task,
        controlVersion: approval.control,
        ref: approval.ref,
        milestones: view.milestones,
        usage: view.usage,
        submissionDigest: view.submission?.submissionDigest,
        budget: options.budget.checkpoint(),
      });
      const proof = await proofOf(options, report, saved, false);
      const db = openIssueCheckpoints((await storeOf(options)).store);
      try {
        if (!db.pause(proof, JSON.stringify(saved))) throw Error('Repair already recorded');
      } finally {
        db.close();
      }
      pending = saved;
    },
    async claim(report: ImportedIssue, ref: unknown) {
      if (!pending) return;
      if (pending.ref !== ref) throw Error('Stale continuation');
      const proof = await proofOf(options, report, pending, false);
      const db = openIssueCheckpoints((await storeOf(options)).store, 'update');
      try {
        if (!db.claim(proof)) throw Error('Uncertain continuation');
      } finally {
        db.close();
      }
      authority = proof;
    },
    async finish(report: ImportedIssue, view: ExperimentView, receipt: ReturnType<RepairConfig['receipt']>, patch: string | undefined) {
      if (
        !pending ||
        !authority ||
        !receipt ||
        view.status !== 'completed' ||
        !patch ||
        view.id !== pending.experimentId ||
        view.taskId !== pending.taskId ||
        view.runId !== pending.runId ||
        view.workspaceId !== pending.workspaceId
      )
        return;
      const settled = decoded({ ...pending, patch, version: view.version, milestones: view.milestones, usage: view.usage, budget: options.budget.checkpoint() });
      const proof = await proofOf(options, report, settled, true);
      const db = openIssueCheckpoints((await storeOf(options)).store, 'update');
      try {
        if (!db.complete(authority, proof, JSON.stringify({ ...settled, patch }))) throw Error('Delivery checkpoint unavailable');
      } finally {
        db.close();
      }
    },
    handler(resume: (saved: PausedIssue, report: ImportedIssue, signal: AbortSignal) => Promise<Result>) {
      let offered: { key: string; token: string; seal: string } | undefined;
      return async (report: ImportedIssue, action: Readonly<Record<string, unknown>>, signal: AbortSignal) => {
        const key = idOf(action['key']);
        if (!key) return interrupted;
        const opening = action['kind'] === 'start' && only(action, ['kind', 'key']);
        const prior = offered;
        if (!opening) {
          if (!prior || key !== prior.key || action['kind'] !== 'repair' || action['choice'] !== 'resume' || action['token'] !== prior.token || !only(action, ['key', 'token', 'choice', 'kind']))
            return interrupted;
          offered = undefined;
        }
        const db = openIssueCheckpoints((await storeOf(options)).store, 'read');
        let saved: PausedIssue;
        try {
          const record = db.read(report.digest);
          if (!record || (!opening && record.proof !== prior?.seal)) return interrupted;
          const data: unknown = JSON.parse(record.facts);
          saved = decoded(data);
          const proof = await proofOf(options, report, saved, record.status === 'delivered');
          if (!db.matches(proof, record.proof)) return interrupted;
          signal.throwIfAborted();
          const history = saved.milestones?.map(m => m.kind + ' · ' + m.outcome).join('\n');
          if (record.status === 'delivered') {
            if (!opening || !isObj(data) || typeof data['patch'] !== 'string') return interrupted;
            return { outcome: 'delivered', message: 'Completed', details: 'Targeted and required regression checks passed. Review accepted.\n' + data['patch'] };
          }
          if (opening) {
            offered = { key, token: randomUUID(), seal: record.proof };
            return { message: 'Approved. Resume explicitly to continue.', details: history, actions: [{ label: 'Resume', action: { kind: 'repair', key, choice: 'resume', token: offered.token } }] };
          }
        } finally {
          db.close();
        }
        pending = saved;
        return resume(saved, report, signal);
      };
    },
  };
}
