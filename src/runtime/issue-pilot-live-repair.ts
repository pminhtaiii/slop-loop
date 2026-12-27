/** Route an explicitly consented repair through the registered UC-03 console and its UC-05 owner. */
import { observeLocalRepair } from './repair-progress.ts';
import { randomUUID } from 'node:crypto';
import { issueRecovery } from './issue-pilot-recovery.ts';
import { resumeIssue } from './issue-pilot-routing.ts';
import { openLiveExperiment, type ExperimentOptions } from './issue-pilot-live-experiment.ts';
import { createRepairLane, type RepairConfig } from './issue-pilot-repair.ts';
import { isObj } from './workspace-ui-repair-request.ts';
import type { ExperimentView } from './evaluation-service-types.ts';

type LiveRepairOptions = ExperimentOptions &
  Pick<RepairConfig, 'assess' | 'source' | 'commit'> & {
    readonly reportDigest: string;
    /** Only the original isolated host may record a checkpoint. Replacement hosts must use reopen. */
    readonly recovery?: 'record' | 'reopen';
    readonly preauthorized?: Omit<NonNullable<RepairConfig['preauthorized']>, 'reportDigest'>;
    readonly timeoutMs?: number;
    readonly bugInput: Readonly<{ goal: string; observedBehavior: string; expectedBehavior: string; reproduction: string; acceptanceCriteria: readonly string[] }>;
  };
type Owner = ReturnType<typeof openLiveExperiment>;
async function presentation(owner: Owner, experiment: ExperimentView) {
  const current = await owner.approval.presentation(experiment.id);
  if (!current.ok || !isObj(current.value) || current.value['taskId'] !== experiment.taskId) throw Error('Missing current approval');
  const control = current.value['control'],
    proposal = current.value['presentation'],
    inspection = current.value['inspection'];
  if (
    !isObj(control) ||
    control['mode'] !== 'waiting' ||
    !isObj(proposal) ||
    !isObj(inspection) ||
    proposal['presentationDigest'] !== inspection['presentationDigest'] ||
    control['version'] !== (await owner.approval.waitingVersion?.(experiment.id))
  )
    throw Error('Stale presentation');
  const page = proposal['page'],
    pages = inspection['pages'];
  if (!isObj(page) || page['truncated'] || !Array.isArray(pages) || !pages.length || pages.length !== page['pageCount'] || !pages.every(v => typeof v === 'string' && v.trim()))
    throw Error('Incomplete approval');
  const text = pages.join('\n');
  if (Buffer.byteLength(text) > 8192) throw Error('Approval requires manual inspection');
  return { text, owner: current.value, presentationDigest: proposal['presentationDigest'], expectedVersion: proposal['requestVersion'] };
}

export function createLiveRepair(input: LiveRepairOptions): ReturnType<typeof createRepairLane> {
  const options = { ...input, env: { ...input.env }, bugInput: structuredClone(input.bugInput) };
  const { repositoryId, checkSetId, commit, revision, source, reportDigest, bugInput } = options;
  if (!/^[a-f0-9]{64}$/u.test(reportDigest) || typeof options.permitsText !== 'function') throw Error('Invalid pilot repair registration');
  const target = { repositoryId, checkSetId, commit, revision };
  let owner: Owner | undefined;
  const admitted = new Map<string, string>();
  let approved: { id: string; ref: string; task: number; control: number } | undefined;
  const recovery = options.recovery ? issueRecovery(options) : undefined;
  const config: RepairConfig = {
    async confirmResume(id, direction) {
      const receipt = approved;
      if (!owner || !receipt || receipt.id !== id || receipt.ref !== direction['decisionRef']) return false;
      const versions = await owner.control.versions?.(id);
      return (
        approved === receipt &&
        versions?.taskVersion === receipt.task &&
        versions.controlVersion === receipt.control &&
        direction['expectedTaskVersion'] === receipt.task &&
        direction['expectedControlVersion'] === receipt.control
      );
    },
    ...target,
    ...(options.verifyDirection ? { permitsRevision: options.permitsText, revisionAvailable: async (id: string) => (await owner?.revisionAvailable(id)) === true } : {}),
    source,
    provenance: 'real',
    timeoutMs: options.timeoutMs ?? 180000,
    ...(options.preauthorized ? { preauthorized: { ...options.preauthorized, reportDigest } } : {}),
    ...(options.onStage ? { onStage: options.onStage } : {}),
    assess: options.assess,
    receipt: id => owner?.receipt(id),
    deliveredDiff: id => owner?.deliveredDiff(id),
    async admit(report, taskId, signal) {
      signal.throwIfAborted();
      if (report.digest !== reportDigest || owner) return;
      owner = openLiveExperiment(options);
      return { ...target, taskId, request: { profileId: owner.profileId, source: { kind: 'bug', repositoryId, checkSetId, bugInput } } };
    },
    async lookupStart(key, signal) {
      signal.throwIfAborted();
      const experimentId = admitted.get(key);
      if (!experimentId || !owner) return;
      const record = owner.service.getExperiment(experimentId);
      if (!record.ok || record.value.submission?.repositoryId !== repositoryId || record.value.submission.checkSetId !== checkSetId) return;
      const { taskId, runId } = record.value.taskId ? record.value : (owner.binding(experimentId) ?? {});
      if (!taskId || !runId) return;
      return { taskId, runId, reportDigest, experimentId, idempotencyKey: key };
    },
    async execute(command, signal, observe) {
      if (!owner || command.report.digest !== reportDigest) throw Error('Unregistered repair');
      const active = owner;
      const { service, approval, control } = active;
      const { taskId, experimentId: id, request } = command;
      const execute = () =>
        active.run(signal, async () => {
          let view: ExperimentView;
          if (command.kind === 'start') {
            if (request['idempotencyKey'] !== taskId || admitted.has(taskId)) throw Error('Invalid start');
            options.onStage?.('start');
            const reply = await service.startExperiment(request, key => {
              admitted.set(taskId, key);
              options.onStage?.('admitted');
            });
            if (!reply.ok) options.onStage?.('start-refused', reply.status);
            if (!reply.ok || reply.value.receipt.experimentId !== admitted.get(taskId) || reply.value.receipt.idempotencyKey !== taskId) throw Error('Start not confirmed');
            view = reply.value.experiment;
          } else {
            if (!id || admitted.get(taskId) !== id) throw Error('Unknown experiment');
            if (command.kind === 'decision') {
              options.onStage?.('decision');
              const result = await approval.decide({ ...request, experimentId: id });
              const snapshot = service.getExperiment(id);
              if (!result.ok || !isObj(result.value) || !snapshot.ok) throw Error('Decision unavailable');
              const versions = await control.versions?.(id);
              const ref = result.value['eventRef'];
              approved =
                request['decision'] === 'approve' && result.value['outcome'] === 'ok' && typeof ref === 'string' && versions
                  ? { id, ref, task: versions.taskVersion, control: versions.controlVersion }
                  : undefined;
              if (approved && recovery) await recovery.pause(command.report, snapshot.value, approved);
              return { experiment: { ...snapshot.value }, decision: { ...result.value, expectedTaskVersion: versions?.taskVersion, expectedControlVersion: versions?.controlVersion } };
            }
            if (command.kind === 'resume' && options.recovery === 'record') await recovery?.claim(command.report, request['decisionRef']);
            approved = undefined;
            options.onStage?.(command.kind);
            const direction = await service.issueDirection({ ...request, id });
            if (!direction.ok || !('receiptRef' in direction.value.receipt)) throw Error('Resume refused');
            signal.throwIfAborted();
            const resumed = await service.continueExperiment({
              id,
              directionRef: direction.value.receipt.receiptRef,
              expectedVersion: direction.value.experiment.version,
              idempotencyKey: randomUUID(),
            });
            if (!resumed.ok) throw Error('Continuation unavailable');
            view = resumed.value.experiment;
            if (recovery && view.status === 'completed') await recovery.finish(command.report, view, active.receipt(id), active.deliveredDiff(id));
          }
          options.onStage?.('experiment', view.status);
          return { experiment: { ...view }, ...(view.status === 'waiting-approval' ? { approval: await presentation(active, view) } : {}) };
        });
      if (!observe) return execute();
      return observeLocalRepair(event => {
        const experimentId = admitted.get(taskId);
        const binding = experimentId && active.binding(experimentId);
        if (experimentId && binding) observe({ id: experimentId, ...binding, ...event });
      }, execute);
    },
  };
  if (options.recovery === 'reopen' && recovery) {
    const reopen = recovery.handler(async (saved, report, signal) => {
      if (owner) throw Error('Already attached');
      options.budget.restore(saved.budget);
      owner = openLiveExperiment(options);
      signal.throwIfAborted();
      // Claim before acquiring a replacement workspace writer. A lost reply or dead host stays held.
      await recovery.claim(report, saved.ref);
      await owner.attach(saved, bugInput);
      const id = saved.experimentId;
      const taskId = saved.taskId;
      admitted.set(taskId, id);
      approved = { id, ref: saved.ref, task: saved.taskVersion, control: saved.controlVersion };
      const request = { kind: 'resume', expectedTaskVersion: saved.taskVersion, expectedControlVersion: saved.controlVersion, decisionRef: saved.ref, idempotencyKey: randomUUID() };
      if (!(await config.confirmResume?.(id, request))) throw Error('Approval no longer valid');
      const result = await config.execute({ kind: 'resume', taskId, report, experimentId: id, request }, signal);
      const receipt = owner.receipt(id);
      const patch = owner.deliveredDiff(id);
      if (!receipt || result.experiment['status'] !== 'completed' || !patch) throw Error('Verification incomplete');
      return { message: 'Completed', outcome: 'delivered', details: 'Targeted and required regression checks passed. Review accepted.\n' + patch };
    });
    const handler: ReturnType<typeof createRepairLane> = async (report, action, signal, _cancel, observer) => {
      if (observer || report.digest !== reportDigest || report.commit !== commit) return { message: 'Repair registration changed.' };
      return reopen(report, action, signal);
    };
    resumeIssue.set(handler, handler);
    return handler;
  }
  const lane = createRepairLane(config);
  return async (report, action, signal, registerCancel, observer) => {
    if (report.digest !== reportDigest) return { message: 'Repair registration changed.' };
    const result = await lane(report, action, signal, registerCancel, observer);
    // Classic callers receive the message. The thread also needs the uncertainty flag for reconciliation.
    if (!observer && isObj(result) && result['uncertain'] === true) return { message: result['message'] };
    return result;
  };
}
