import type { IncomingMessage, ServerResponse } from 'node:http';
import { isDeepStrictEqual } from 'node:util';
import type { WorkspaceActivityRegistry } from './workspace-ui-activity.ts';
import { progressProjector, projectRepair, commentarySeenSet } from './workspace-ui-repair-projection.ts';
import { issueProject, liveControl } from './issue-live-control.ts';
import { only, idOf, isObj, sendJson } from './workspace-ui-repair-request.ts';
type Obj = Record<string, unknown>;
export interface IssueProgress {
  id: string;
  taskId: string;
  runId: string;
  operation?: unknown;
  tool?: unknown;
  update?: unknown;
  admittedRefs?: unknown;
}
export interface IssueObservation {
  control?: ReturnType<typeof liveControl>;
  stage: (stage: 'assessment' | 'admission' | 'decision' | 'continuation') => void;
  progress: (event: IssueProgress) => void;
  snapshot: (exp: Obj, offset: number) => void;
  current?: () => Promise<boolean>;
}
interface Entry {
  id: string;
  body: string;
  ownerScope: string;
  project: string;
  binding: string;
  observer: IssueObservation;
  result?: Obj;
}
/** Retain action receipts without reissuing mutations on replay. One authenticated pilot per server. */
export function issueThreads(
  registry: WorkspaceActivityRegistry,
  scope: (req: IncomingMessage) => string,
): {
  owns: (id: string) => boolean;
  recover: (req: IncomingMessage, res: ServerResponse, body: Obj) => void;
  accept: (req: IncomingMessage, res: ServerResponse, body: Obj, binding: string, run: (observer: IssueObservation) => Promise<unknown>) => Promise<void>;
} {
  const actions = new Map<string, Entry>();
  const latest = new Map<string, string>();
  const streams = new Set<string>();
  return {
    owns: (id: string) => streams.has(id),
    recover(req, res, body) {
      const ownerScope = scope(req),
        project = issueProject(req);
      const visible = [...actions.entries()].filter(([key, entry]) => entry.ownerScope === ownerScope && entry.project === project && latest.get(entry.binding) === key);
      if (!(body['recovery'] === 'list' && only(body, ['recovery'])) && !visible.some(([, entry]) => entry.observer.control?.change(body))) return sendJson(res, 409, { status: 'blocked' });
      const sessions = visible.flatMap(([, entry]) => entry.observer.control?.view() ?? []);
      sendJson(res, 200, { status: 'ready', sessions });
    },
    async accept(req: IncomingMessage, res: ServerResponse, body: Obj, binding: string, run: (observer: IssueObservation) => Promise<unknown>) {
      const key = idOf(req.headers['x-studio-action']);
      const fail = () => sendJson(res, 409, { status: 'blocked', reason: 'Stale issue action. Check owner state.' });
      if (!key) return fail();
      const ownerScope = scope(req);
      const project = issueProject(req);
      const fingerprint = JSON.stringify([ownerScope, project, body]);
      const old = actions.get(key);
      const reading = req.headers['x-studio-read'] !== undefined;
      const receipt = (entry: Entry) => sendJson(res, 202, { status: 'ready', activityId: entry.id });
      if (old) {
        if (old.body !== fingerprint || old.binding !== binding || latest.get(binding) !== key) return fail();
        if (!reading || !old.result) return receipt(old);
        if ((old.observer.current && !(await old.observer.current())) || latest.get(binding) !== key) return fail();
        return sendJson(res, 200, { status: 'ready', activityId: old.id, result: old.result });
      }
      if (reading || actions.size >= 256) return fail();
      const prior = actions.get(latest.get(binding) ?? '');
      const action = isObj(body['action']) ? body['action'] : {};
      if (prior || action['kind'] === 'repair' || action['kind'] === 'clarify') {
        if (prior && (prior.ownerScope !== ownerScope || prior.project !== project)) return fail();
        const result = prior?.result;
        if (!result || prior.body === fingerprint) return fail();
        if (action['kind'] === 'clarify') {
          if (!result['question'] || action['activityId'] !== result['activityId']) return fail();
        } else {
          const choices = result['actions'];
          if (!Array.isArray(choices) || !choices.some(option => isObj(option) && isDeepStrictEqual(option['action'], action))) return fail();
        }
      }
      const slot = registry.allocate({ workflow: 'repair', ownerScope, bindingKey: binding });
      if (!slot.ok) return sendJson(res, slot.status, { status: 'blocked' });
      const id = slot.activityId;
      streams.add(id);
      const origin = 'issue:' + String(action['key']);
      const operations = new Set<string>();
      const progress = progressProjector(registry, origin, operations, true);
      const observer: IssueObservation = {
        control: liveControl(id, String(body['url'])),
        stage(stage) {
          registry.emit(id, {
            kind: 'progress',
            stage,
            summary: { assessment: 'Assessing the report.', admission: 'Checking isolated repair admission.', decision: 'Submitting plan decision.', continuation: 'Requesting continuation.' }[stage],
          });
        },
        progress({ id: experiment, operation, tool, update, admittedRefs }) {
          progress(id, experiment, operation, tool, update, action['choice'] === 'resume', admittedRefs);
        },
        snapshot(exp, offset) {
          const experiment = String(exp['id']);
          registry.emit(id, {
            kind: 'progress',
            stage: 'issue-owner',
            summary: 'Owner state received.',
            optionalFields: { experimentId: experiment, taskId: exp['taskId'], runId: exp['runId'], version: exp['version'] },
          });
          projectRepair(registry, id, exp, {
            idx: offset,
            patches: [...operations].filter(x => x.startsWith('patch_')).length,
            baseline: offset > 0 || [...operations].some(x => x.startsWith('baseline_')),
            diff: false,
            announced: commentarySeenSet(registry, origin + ':' + experiment),
          });
        },
      };
      const entry: Entry = { id, ownerScope, project, body: fingerprint, binding, observer };
      actions.set(key, entry);
      latest.set(binding, key);
      registry.emit(id, { kind: 'started', stage: action['kind'] === 'repair' ? 'issue-action' : 'issue-triage', summary: 'Issue snapshot checked.' });
      receipt(entry);
      void run(observer)
        .catch(() => undefined)
        .then(value => {
          const result = isObj(value) ? value : { message: 'Check owner state before retrying.', uncertain: true };
          observer.control?.end();
          entry.result = result;
          const waiting = Boolean(result['actions'] || result['question']);
          const complete = result['outcome'] === 'delivered' || result['outcome'] === 'answered';
          registry.emit(id, {
            kind: waiting ? 'waiting' : complete ? 'completed' : 'failed',
            stage: waiting ? 'approval_pending' : complete ? 'issue-complete' : 'issue-ended',
            summary: waiting ? 'Awaiting input.' : 'Issue action ended.',
          });
        });
    },
  };
}
