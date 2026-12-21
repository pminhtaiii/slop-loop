/** One repair attempt per issue snapshot in a single operator's pilot server. */
import { randomUUID } from 'node:crypto';
import type { IssuePilotConfig, ImportedIssue } from './issue-pilot.ts';
import type { createIssueReader } from './issue-pilot-import.ts';
import { assessed, type Assess } from './issue-pilot-admission.ts';
import { createWorkspaceActivityRegistry } from './workspace-ui-activity.ts';
import { enablePilotRepairEvidence, admitView, pilotClarification } from './workspace-ui-repair-evidence.ts';
import { idOf, only, parseStart, parseDecision, parseContinue, isObj, intOf, txt } from './workspace-ui-repair-request.ts';
import { matchesStore } from './issue-pilot-checkout.ts';
type Obj = Record<string, unknown>;
type Target = Pick<IssuePilotConfig, 'commit' | 'revision' | 'repositoryId'> & { checkSetId: string };
interface Command {
  kind: 'start' | 'decision' | 'resume';
  taskId: string;
  report: ImportedIssue;
  request: Obj;
  experimentId?: string;
}
export interface RepairConfig extends Target {
  source: string;
  provenance: 'real' | 'mock';
  timeoutMs?: number;
  /** Trusted server registration only. Authorizes one isolated start, never a decision or resume. */
  readonly preauthorized?: { readonly issueId: string; readonly reportDigest: string; readonly read: ReturnType<typeof createIssueReader> };
  readonly onStage?: (stage: string, detail?: string | number) => void;
  assess: Assess;
  admit: (report: ImportedIssue, taskId: string, signal: AbortSignal) => Promise<(Target & { taskId: string; request: Obj }) | undefined>;
  /** Owner stages a fresh isolated checkout only on admitted start. Decisions and resumes must compare the bound action and versions atomically. */
  execute: (command: Command, signal: AbortSignal) => Promise<{ experiment: Obj; approval?: Obj; decision?: Obj }>;
  /** Look up the authoritative start receipt by the idempotency key, independently of the returned experiment. */
  lookupStart: (key: string, signal: AbortSignal) => Promise<{ reportDigest: string; taskId: string; runId: string; experimentId: string; idempotencyKey: string } | undefined>;
  receipt: Parameters<typeof enablePilotRepairEvidence>[1];
  readonly deliveredDiff?: (id: string) => string | undefined;
}
interface Action {
  kind: 'repair';
  key: string;
  token: string;
  choice: string;
}
interface Result {
  outcome?: 'repair-offer' | 'delivered';
  message: string;
  details?: string;
  actions?: { label: string; action: Action }[];
}
const refused = { message: 'Repair blocked. Check assessment and target binding.' };
const uncertain = { message: 'Outcome unknown. Inspect owner state in manual intake before continuing.' };
const stale = { message: 'Stale repair action. Reload owner state.' };
function matches(config: Target, report: Omit<Target, 'checkSetId'>) {
  return config.repositoryId === report.repositoryId && config.commit === report.commit && config.revision === report.revision;
}
/** Build a repair continuation after a trusted Decision 2 repair recommendation. Never infer consent from issue text. */
export function createRepairLane(config: RepairConfig): NonNullable<IssuePilotConfig['continueIssue']> {
  const grant = config.preauthorized && { ...config.preauthorized };
  if (grant && (!/^[1-9]\d{0,19}$/u.test(grant.issueId) || !/^[a-f0-9]{64}$/u.test(grant.reportDigest) || typeof grant.read !== 'function')) throw Error('Invalid repair authorization');
  function timeout() {
    const ms = config.timeoutMs ?? 25000;
    if (!Number.isSafeInteger(ms) || ms < 1 || ms > 1200000) throw Error('Invalid repair timeout');
    return ms;
  }
  timeout();
  const activity = createWorkspaceActivityRegistry();
  enablePilotRepairEvidence(activity, config.receipt);
  const tasks = new Map<string, { key: string; handle: (action: Readonly<Obj>, signal: AbortSignal) => Promise<Result> }>();
  function session(report: ImportedIssue, key: string) {
    const taskId = randomUUID();
    let current: Result = refused;
    let delivered: Obj | undefined;
    let bound: { id: string; task: string; run: string } | undefined,
      version = 0;
    let presentation: Obj | undefined, direction: Obj | undefined;
    function buttons(choices: Record<string, string>) {
      return Object.entries(choices).map(([choice, label]) => ({ label, action: { kind: 'repair' as const, key, choice, token: randomUUID() } }));
    }
    async function step(choice: string, signal: AbortSignal): Promise<Result> {
      if (!matchesStore(config.source, config.revision)) return refused;
      if (choice === 'start') {
        config.onStage?.('assessment');
        if (!(await assessed(config.assess, report, taskId, config.provenance, signal))) return refused;
        if (grant) {
          if (grant.issueId !== report.issueId || grant.reportDigest !== report.digest) return refused;
          config.onStage?.('recheck');
          const fresh = await grant.read(report.url, signal);
          signal.throwIfAborted();
          if (fresh.status !== 'ready' || fresh.report.issueId !== grant.issueId || fresh.report.digest !== grant.reportDigest) return { message: 'Issue changed or unavailable. Refresh the issue.' };
          return step('consent', signal);
        }
        return {
          outcome: 'repair-offer',
          message: 'Opt in to local repair',
          details: report.project + ' · ' + report.commit + ' · ' + config.checkSetId,
          actions: buttons({ consent: 'Start isolated repair', cancel: 'Cancel' }),
        };
      }
      if (choice === 'cancel') return { message: 'Repair cancelled.' };
      let command: Command;
      if (choice === 'consent') {
        config.onStage?.('admission');
        const granted = await config.admit(report, taskId, signal);
        if (!granted || granted.taskId !== taskId || !matches(config, granted) || granted.checkSetId !== config.checkSetId) return refused;
        const request = parseStart({ ...granted.request, idempotencyKey: taskId });
        if (!request || request.source['kind'] !== 'bug' || request.source['repositoryId'] !== config.repositoryId || request.source['checkSetId'] !== config.checkSetId) return refused;
        command = { kind: 'start', report, taskId, request };
      } else {
        if (!bound) return refused;
        const common = { taskId, report, experimentId: bound.id };
        const idempotencyKey = randomUUID();
        if (choice === 'resume') {
          const request = direction && parseContinue({ ...direction, kind: 'resume', idempotencyKey });
          if (!request) return refused;
          command = { ...common, kind: 'resume', request };
        } else {
          const request = presentation && parseDecision({ ...presentation, decision: choice, idempotencyKey });
          if (!request) return refused;
          command = { ...common, kind: 'decision', request };
        }
      }
      signal.throwIfAborted();
      if (!matchesStore(config.source, config.revision)) return refused;
      const { experiment: exp, approval, decision } = await config.execute(command, signal);
      signal.throwIfAborted();
      const id = idOf(exp['id']),
        task = idOf(exp['taskId']),
        run = idOf(exp['runId']),
        next = intOf(exp['version'], 1),
        source = exp['submission'];
      if (!id || !task || !run || !next || next < version || !isObj(source) || source['repositoryId'] !== config.repositoryId || source['checkSetId'] !== config.checkSetId) return uncertain;
      if (!bound) {
        config.onStage?.('lookup-start');
        const mapped = await config.lookupStart(taskId, signal);
        if (signal.aborted || !mapped || mapped.idempotencyKey !== taskId || mapped.reportDigest !== report.digest || mapped.taskId !== task || mapped.runId !== run || mapped.experimentId !== id)
          return uncertain;
        bound = { id, task, run };
      }
      if (bound.id !== id || bound.task !== task || bound.run !== run) return uncertain;
      version = next;
      const view = { ...exp };
      config.onStage?.('evidence');
      if (!admitView(activity, view)) return uncertain;
      const reason = txt(view['pilotEvidence']);
      if (!reason || reason.startsWith('Receipt missing or stale')) return { message: reason ?? uncertain.message };
      if (command.kind === 'decision') {
        const ref = idOf(decision?.['eventRef']),
          out = decision?.['outcome'];
        if (!ref) return uncertain;
        if (choice === 'reject') return out === 'paused' || out === 'ok' ? { message: 'Repair rejected.' } : uncertain;
        if (out !== 'ok') return uncertain;
        direction = { decisionRef: ref, expectedTaskVersion: decision?.['expectedTaskVersion'], expectedControlVersion: decision?.['expectedControlVersion'] };
        if (!parseContinue({ ...direction, kind: 'resume' })) return uncertain;
        return { message: 'Approved. Resume explicitly to continue.', actions: buttons({ resume: 'Resume' }) };
      }
      if (view['status'] === 'waiting-info') {
        const details = pilotClarification(view);
        return details ? { message: reason, details } : { message: reason };
      }
      const diff = exp['diff'];
      const patch = isObj(diff) ? txt(diff['patch'], 8192) : undefined;
      if (view['status'] === 'completed' && reason === 'Delivery confirmed') {
        delivered = structuredClone(exp);
        return {
          outcome: 'delivered',
          message: 'Completed',
          details: ['Targeted and required regression checks passed. Review accepted.', config.deliveredDiff?.(id) ?? patch].filter(Boolean).join('\n'),
        };
      }
      if (view['status'] !== 'waiting-approval' || !approval) return { message: reason };
      const text = txt(approval['text'], 8192);
      presentation = { presentationDigest: approval['presentationDigest'], expectedVersion: approval['expectedVersion'] };
      if (!text || !parseDecision({ ...presentation, decision: 'approve', idempotencyKey: taskId })) return uncertain;
      return { message: reason, details: [text, patch].filter(Boolean).join('\n'), actions: buttons({ approve: 'Approve', reject: 'Reject' }) };
    }
    let pending: Promise<Result> | undefined;
    return async (action: Readonly<Obj>, parent: AbortSignal) => {
      const start = action['kind'] === 'start' && only(action, ['kind', 'key']);
      if (start && pending) {
        const result = await pending;
        if (result.outcome !== 'delivered') return result;
        const view = { ...delivered };
        if (!delivered || !admitView(activity, view) || view['status'] !== 'completed' || view['pilotEvidence'] !== 'Delivery confirmed')
          return { message: txt(view['pilotEvidence']) ?? uncertain.message };
        return result;
      }
      const selected = current.actions?.find(x => x.action.token === action['token'] && x.action.choice === action['choice']);
      if (!start && (!selected || action['kind'] !== 'repair' || !only(action, ['kind', 'key', 'choice', 'token']))) return stale;
      current = uncertain;
      const signal = AbortSignal.any([parent, AbortSignal.timeout(timeout())]);
      const choice = start ? 'start' : String(action['choice']);
      const run = async () => {
        if (signal.aborted) return uncertain;
        const stop = new Promise<Result>(resolve => signal.addEventListener('abort', () => resolve(uncertain), { once: true }));
        try {
          return await Promise.race([stop, step(choice, signal)]);
        } catch {
          config.onStage?.('unknown');
          return uncertain;
        }
      };
      pending = run().then(result => (current = result));
      return pending;
    };
  }
  return async (report, action, signal) => {
    const key = idOf(action['key']);
    if (!key || !matches(config, report)) return refused;
    let task = tasks.get(report.digest);
    if (!task) {
      if (tasks.size >= 64 || action['kind'] !== 'start' || !only(action, ['kind', 'key'])) return stale;
      task = { key, handle: session(report, key) };
      tasks.set(report.digest, task);
    }
    return task.key === key ? task.handle(action, signal) : stale;
  };
}
