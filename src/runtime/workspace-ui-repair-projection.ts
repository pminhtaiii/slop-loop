/** Project confirmed owner milestones once per activity, including the diff summary. */
import type { WorkspaceActivityRegistry } from './workspace-ui-activity.ts';
import { isObj } from './workspace-ui-repair-request.ts';

type Obj = Record<string, unknown>;
const STAGES: Readonly<Record<string, string>> = {
  investigation_completed: 'investigate',
  plan_proposed: 'proposed_plan',
  plan_approved: 'approval_recorded',
  patch_applied: 'patch_applied',
  verification_completed: 'verify',
  review_completed: 'review',
  replan_triggered: 'replan',
  task_completed: 'deliver',
};

/** Advance the activity cursor across successive owner snapshots, skipping already streamed patches. */
export function projectRepair(activity: WorkspaceActivityRegistry, aid: string, exp: Obj, tr: { idx: number; baseline: boolean; diff: boolean; patches: number }): void {
  const eid = String(exp['id']),
    ms = Array.isArray(exp['milestones']) ? exp['milestones'] : [];
  for (; tr.idx < ms.length; tr.idx += 1) {
    const m = ms[tr.idx];
    if (!isObj(m)) continue;
    const k = typeof m['kind'] === 'string' ? m['kind'] : 'stage_update',
      st = Object.hasOwn(STAGES, k) ? (STAGES[k] ?? 'stage_update') : 'stage_update',
      out = typeof m['outcome'] === 'string' ? m['outcome'] : 'info';
    if (k === 'patch_applied' && out === 'success' && tr.patches > 0) {
      tr.patches--;
      continue;
    }
    if (k === 'task_completed' && out !== 'failure' && exp['status'] === 'completed') continue;
    activity.emit(aid, { kind: 'progress', stage: st, summary: 'Milestone recorded.', optionalFields: { experimentId: eid, outcome: out === 'success' || out === 'failure' ? out : 'info' } });
  }
  if (!tr.baseline && ['waiting-approval', 'completed', 'implemented-unverified'].includes(String(exp['status']))) {
    tr.baseline = true;
    activity.emit(aid, { kind: 'progress', stage: 'failing_check', summary: 'No individual baseline results were reported.', optionalFields: { experimentId: eid } });
  }
  const rep = isObj(exp['workflowReport']) ? exp['workflowReport'] : undefined,
    diff = rep && isObj(rep['diff']) ? rep['diff'] : undefined,
    cnt = diff && Array.isArray(diff['changedFiles']) ? diff['changedFiles'].length : 0;
  if (!tr.diff && diff && (typeof diff['patch'] === 'string' || cnt > 0)) {
    tr.diff = true;
    activity.emit(aid, { kind: 'progress', stage: 'diff_available', summary: 'Diff available.', ...(cnt > 0 ? { counts: { changedFiles: cnt } } : {}), optionalFields: { experimentId: eid } });
  }
}

/** Accept only bounded host facts. A delayed hint cannot reopen a settled operation. */
export function admitOperation(seen: Set<string>, operation: unknown, continuing: boolean): { stage: string; outcome: string } | undefined {
  if (typeof operation !== 'string' || seen.has(operation)) return;
  const check = /^((?:baseline|verification)_[1-9][0-9]{0,2})_(preparing|validating|pass|fail|error|timeout|not-run)$/u.exec(operation);
  const patch = /^patch_[1-9][0-9]{0,2}_applied$/u.test(operation);
  if (check) {
    const key = check[1];
    if (['pass', 'fail', 'error', 'timeout', 'not-run'].some(status => seen.has(key + '_' + status))) return;
    if (check[2] === 'preparing' && seen.has(key + '_validating')) return;
  } else if (operation === 'resumed') {
    if (!continuing) return;
  } else if (!patch) {
    if (!['workspace_setup', 'workspace_ready', 'workspace_failed'].includes(operation) || seen.has('workspace_ready') || seen.has('workspace_failed')) return;
  }
  seen.add(operation);
  const outcome = patch || operation.endsWith('_pass') ? 'success' : /_(?:failed|fail|timeout|error)$/u.test(operation) ? 'failure' : 'info';
  return { stage: patch ? 'patch_applied' : operation, outcome };
}
