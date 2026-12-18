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

export function projectRepair(activity: WorkspaceActivityRegistry, aid: string, exp: Obj, tr: { idx: number; baseline: boolean; diff: boolean }) {
  const eid = String(exp['id']),
    ms = Array.isArray(exp['milestones']) ? exp['milestones'] : [];
  for (; tr.idx < ms.length; tr.idx += 1) {
    const m = ms[tr.idx];
    if (!isObj(m)) continue;
    const k = typeof m['kind'] === 'string' ? m['kind'] : 'stage_update',
      st = STAGES[k] ?? 'stage_update',
      out = typeof m['outcome'] === 'string' ? m['outcome'] : 'info';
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
