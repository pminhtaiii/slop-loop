import { threadOutcome } from './thread-outcome.ts';
import { threadApprovalView } from './thread-approval-view.ts';
import { threadDecisionState } from './thread-decision-state.ts';
import { threadApproval } from './thread-approval.ts';

export const threadRepair = String.raw`
${threadApprovalView}
${threadDecisionState}
${threadApproval}
${threadOutcome}
async function followRepair(t, receipt, key, status) {
  const signal = t.controller.signal;
  t.pending = t.locked = true;
  status.textContent = tr('Following isolated repair…', 'Đang theo dõi lần sửa trong môi trường cô lập…');
  await questionActivity(t, receipt.activityId, status);
  const latest = await request('conversations/intake', { idempotencyKey: key, action: 'status' }, signal);
  if (latest.activityId !== receipt.activityId) throw Error();
  if (latest.state === 'manual') {
    t.locked = t.pending = false;
    append(
      t,
      el('p', tr('No repair started. Check the host and selected project.', 'Chưa bắt đầu sửa lỗi. Kiểm tra máy chủ và dự án.')),
    );
    return;
  }
  if (!latest.experimentId) throw Error();
  const path = 'conversations/repairs/' + encodeURIComponent(latest.experimentId);
  const state = await request(path, null, signal);
  const experiment = state.experiment || state;
  if (experiment.id !== latest.experimentId || !Number.isSafeInteger(experiment.version)) throw Error();
  t.repair = { path, experiment, facts: latest.facts, activityId: receipt.activityId };
  await displayRepair(t, experiment);
}
async function displayRepair(t, experiment) {
  if (experiment.status === 'waiting-approval') {
    const r = t.repair;
    const owner = await request(r.path + '/approval', null, t.controller.signal).catch(() => null);
    if (r !== t.repair || t.controller.signal.aborted) return;
    if (validPlan(experiment,owner) && !r.seen?.has(owner.presentation.presentationDigest)) {
      approvalActions(t,r,owner,planView(t,experiment,owner));
      return;
    }
  }
  if (['failed', 'completed', 'incomplete', 'implemented-unverified'].includes(experiment.status)) {
    t.pending = t.locked = false;
    return displayOutcome(t, experiment, t.repair.prior);
  }
  const card = append(t, el('section'));
  for (const m of experiment.milestones || []) {
    if (['plan_proposed', 'baseline_completed', 'reproduction_completed'].includes(m.kind) && typeof m.summary === 'string') {
      card.append(el('p', m.summary, 'talk'));
    }
  }
  if (experiment.status === 'waiting-approval') {
    card.append(
      el('strong', tr('Waiting for plan approval', 'Đang chờ phê duyệt kế hoạch')),
      el('p', tr('Awaiting input from the repair host. Check the plan details there before continuing.', 'Đang chờ thông tin từ máy chủ sửa lỗi. Kiểm tra chi tiết kế hoạch tại đó trước khi tiếp tục.')),
    );
    return;
  }
  t.pending = t.locked = true;
  card.append(el('p', tr('Repair status: ', 'Trạng thái sửa lỗi: ') + experiment.status));
}
`;
