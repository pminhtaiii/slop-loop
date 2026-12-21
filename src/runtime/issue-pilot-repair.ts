/** One repair attempt per issue snapshot in a single operator's pilot server. */
import type { IssueObservation, IssueProgress } from './issue-pilot-thread.ts';
import { issueEvidence } from './issue-pilot-delivery.ts';
import type { createIssueReader } from './issue-pilot-import.ts';
import { randomUUID } from 'node:crypto';
import type { IssuePilotConfig, ImportedIssue } from './issue-pilot.ts';
import { assessed, type Assess } from './issue-pilot-admission.ts';
import { createWorkspaceActivityRegistry } from './workspace-ui-activity.ts';
import { enablePilotRepairEvidence, admitView } from './workspace-ui-repair-evidence.ts';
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
  /** Trusted host permission for one assessed start only. */
  readonly preauthorized?: { readonly issueId: string; readonly reportDigest: string; readonly read: ReturnType<typeof createIssueReader> };
  readonly onStage?: (stage: string, detail?: string | number) => void;
  assess: Assess;
  admit: (report: ImportedIssue, taskId: string, signal: AbortSignal) => Promise<(Target & { taskId: string; request: Obj }) | undefined>;
  /** Authoritative read of the approved, still paused decision and its expected versions. */
  confirmResume?: (id: string, direction: Readonly<Obj>) => Promise<boolean>;
  deliveredDiff?: (id: string) => string | { patch: string; changedFiles: readonly string[] } | undefined;
  /** Compare versions and actions atomically. Report only progress bound by the owner to this execution. */
  execute: (command: Command, signal: AbortSignal, observe?: (event: IssueProgress) => void) => Promise<{ experiment: Obj; approval?: Obj; decision?: Obj }>;
  /** Look up the authoritative start receipt by the idempotency key, independently of the returned experiment. */
  lookupStart: (key: string, signal: AbortSignal) => Promise<{ reportDigest: string; taskId: string; runId: string; experimentId: string; idempotencyKey: string } | undefined>;
  receipt: Parameters<typeof enablePilotRepairEvidence>[1];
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
  evidence?: Obj;
  action?: string;
  uncertain?: boolean;
  actions?: { label: string; action: Action }[];
}
const refused = { message: 'Repair blocked. Check assessment and target binding.' };
const uncertain = { uncertain: true, message: 'Outcome unknown. Inspect owner state in manual intake before continuing.' };
const stale = { message: 'Stale repair action. Reload owner state.' };
function matches(config: Target, report: Omit<Target, 'checkSetId'>) {
  return config.repositoryId === report.repositoryId && config.commit === report.commit && config.revision === report.revision;
}
/** Build a repair continuation after a trusted Decision 2 repair recommendation. Never infer consent from issue text. */
export function createRepairLane(config: RepairConfig): NonNullable<IssuePilotConfig['continueIssue']> {
  const activity = createWorkspaceActivityRegistry();
  enablePilotRepairEvidence(activity, config.receipt);
  const registration = config.preauthorized;
  const tasks = new Map<string, { key: string; threaded: boolean; handle: (action: Readonly<Obj>, signal: AbortSignal, observer?: IssueObservation) => Promise<Result> }>();
  function session(report: ImportedIssue, key: string) {
    const taskId = randomUUID();
    let offset = 0;
    const seen = new Set<string>();
    let current: Result = refused;
    let delivered: Obj | undefined;
    let bound: { id: string; task: string; run: string } | undefined,
      version = 0;
    let presentation: Obj | undefined, direction: Obj | undefined;
    function buttons(choices: Record<string, string>) {
      return Object.entries(choices).map(([choice, label]) => ({ label, action: { kind: 'repair' as const, key, choice, token: randomUUID() } }));
    }
    async function step(choice: string, signal: AbortSignal, observer?: IssueObservation): Promise<Result> {
      if (!matchesStore(config.source, config.revision)) return refused;
      if (choice === 'start') {
        observer?.stage('assessment');
        if (!(await assessed(config.assess, report, taskId, config.provenance, signal))) return refused;
        const grant = config.preauthorized;
        if (grant !== registration) return refused;
        if (grant) {
          if (grant.issueId !== report.issueId || grant.reportDigest !== report.digest) return refused;
          const currentReport = await grant.read(report.url, signal);
          if (signal.aborted || currentReport.status !== 'ready' || currentReport.report.digest !== report.digest || !matches(config, currentReport.report) || config.preauthorized !== grant)
            return refused;
          return step('consent', signal, observer);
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
        observer?.stage('admission');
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
          if (observer && (!direction || !(await config.confirmResume?.(bound.id, { ...direction })))) return stale;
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
      if (!matchesStore(config.source, config.revision) || config.preauthorized !== registration) return refused;
      let active = true;
      let admitted = bound;
      const observe = (event: IssueProgress) => {
        if (!active || signal.aborted || !idOf(event.id) || !idOf(event.taskId) || !idOf(event.runId)) return;
        admitted ??= { id: event.id, task: event.taskId, run: event.runId };
        if (event.id !== admitted.id || event.taskId !== admitted.task || event.runId !== admitted.run || (isObj(event.update) && event.update['runId'] !== event.runId)) return;
        observer?.progress(event);
      };
      if (command.kind === 'decision') observer?.stage('decision');
      if (command.kind === 'resume') observer?.stage('continuation');
      const {
        experiment: exp,
        approval,
        decision,
      } = await config.execute(command, signal, observer ? observe : undefined).finally(() => {
        active = false;
      });
      signal.throwIfAborted();
      const id = idOf(exp['id']),
        task = idOf(exp['taskId']),
        run = idOf(exp['runId']),
        next = intOf(exp['version'], 1),
        source = exp['submission'];
      if (!id || !task || !run || !next || next < version || !isObj(source) || source['repositoryId'] !== config.repositoryId || source['checkSetId'] !== config.checkSetId) return uncertain;
      if (!bound) {
        const mapped = await config.lookupStart(taskId, signal);
        if (signal.aborted || !mapped || mapped.idempotencyKey !== taskId || mapped.reportDigest !== report.digest || mapped.taskId !== task || mapped.runId !== run || mapped.experimentId !== id)
          return uncertain;
        bound = { id, task, run };
      }
      if (bound.id !== id || bound.task !== task || bound.run !== run) return uncertain;
      if (admitted && (admitted.id !== id || admitted.run !== run || admitted.task !== task)) return uncertain;
      version = next;
      const view = { ...exp };
      if (!admitView(activity, view)) return uncertain;
      const reason = txt(view['pilotEvidence']);
      if (!reason || reason.startsWith('Receipt missing or stale')) return { message: reason ?? uncertain.message };
      observer?.snapshot(view, offset);
      offset = Array.isArray(view['milestones']) ? view['milestones'].length : 0;
      if (command.kind === 'decision') {
        const ref = idOf(decision?.['eventRef']),
          out = decision?.['outcome'];
        if (!ref) return uncertain;
        if (choice === 'reject') return out === 'paused' || out === 'ok' ? { message: 'Repair rejected.' } : uncertain;
        if (out !== 'ok') return uncertain;
        direction = { decisionRef: ref, expectedTaskVersion: decision?.['expectedTaskVersion'], expectedControlVersion: decision?.['expectedControlVersion'] };
        if (!parseContinue({ ...direction, kind: 'resume' })) return uncertain;
        if (observer) {
          const target = { ...direction };
          observer.current = async () => direction?.['decisionRef'] === ref && (await config.confirmResume?.(id, { ...target })) === true;
        }
        return { message: 'Approved. Resume explicitly to continue.', actions: buttons({ resume: 'Resume' }) };
      }
      const diff = exp['diff'];
      const patch = isObj(diff) ? txt(diff['patch'], 8192) : undefined;
      if (view['status'] === 'completed' && reason === 'Delivery confirmed') {
        delivered = structuredClone(exp);
        if (observer) {
          observer.current = async () => {
            const copy = { ...exp };
            return admitView(activity, copy) && copy['pilotEvidence'] === 'Delivery confirmed';
          };
          return { outcome: 'delivered', message: 'Completed', evidence: issueEvidence(view, config.deliveredDiff?.(id)) };
        }
        return { outcome: 'delivered', message: 'Completed', details: ['Targeted and required regression checks passed. Review accepted.', patch].filter(Boolean).join('\n') };
      }
      if (view['status'] !== 'waiting-approval' || !approval) return observer && view['status'] === 'failed' ? { message: reason, evidence: issueEvidence(view) } : { message: reason };
      const text = txt(approval['text'], 8192);
      presentation = { presentationDigest: approval['presentationDigest'], expectedVersion: approval['expectedVersion'] };
      if (!text || !parseDecision({ ...presentation, decision: 'approve', idempotencyKey: taskId })) return uncertain;
      if (observer) {
        const digest = String(presentation['presentationDigest']);
        if (seen.has(digest) || seen.size >= 4) return uncertain;
        seen.add(digest);
        const action = txt(approval['action'], 1024);
        return {
          message: reason,
          details: [text, patch].filter(Boolean).join('\n'),
          ...(action ? { action } : {}),
          actions: buttons(config.confirmResume ? { approve: 'Approve', reject: 'Reject' } : { reject: 'Reject' }),
        };
      }
      return { message: reason, details: [text, patch].filter(Boolean).join('\n'), actions: buttons({ approve: 'Approve', reject: 'Reject' }) };
    }
    let pending: Promise<Result> | undefined;
    return async (action: Readonly<Obj>, parent: AbortSignal, observer?: IssueObservation) => {
      const start = action['kind'] === 'start' && only(action, ['kind', 'key']);
      if (start && pending) {
        if (observer) return stale;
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
      const signal = AbortSignal.any([parent, AbortSignal.timeout(config.timeoutMs ?? 25000)]);
      const choice = start ? 'start' : String(action['choice']);
      const run = async () => {
        if (signal.aborted) return uncertain;
        const stop = new Promise<Result>(resolve => signal.addEventListener('abort', () => resolve(uncertain), { once: true }));
        try {
          return await Promise.race([stop, step(choice, signal, observer)]);
        } catch {
          return uncertain;
        }
      };
      pending = run().then(result => (current = result));
      return pending;
    };
  }
  return async (report, action, signal, _cancel, observer) => {
    const key = idOf(action['key']);
    if (!key || !matches(config, report)) return refused;
    let task = tasks.get(report.digest);
    if (!task) {
      if (tasks.size >= 64 || action['kind'] !== 'start' || !only(action, ['kind', 'key'])) return stale;
      task = { key, threaded: !!observer, handle: session(report, key) };
      tasks.set(report.digest, task);
    }
    return task.key === key && task.threaded === !!observer ? task.handle(action, signal, observer) : stale;
  };
}
