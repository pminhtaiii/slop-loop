export const threadApprovalView = String.raw`
function planHeader(card, title) {
  card.className = 'plan review';
  const header = el('div', '', 'line');
  const status = el('span', tr('Awaiting approval', 'Chờ phê duyệt'), 'subtle');
  status.setAttribute('role', 'status');
  header.append(el('strong', title), status);
  card.append(header);
  return status;
}
function planSteps(card, steps) {
  const list = el('ol');
  for (const step of steps) if (step) list.append(el('li', step));
  card.append(list);
}
// Questions read the displayed evidence only. A message is never an approval or direction.
function planQuestions(t, action, targets, checks, why, consequences) {
  t.planQuestion = text => {
    if (/approv|resume|continue|decline|reject|duyệt|tiếp tục|từ chối/iu.test(text))
      return tr('Use the buttons on the plan to decide. Work is still paused.', 'Hãy dùng các nút trên kế hoạch. Công việc vẫn tạm dừng.');
    if (/test|check|verify|kiểm tra/iu.test(text)) return checks;
    if (/why|cause|explain|vì sao|tại sao/iu.test(text)) return why;
    if (/file|where|scope|tệp|phạm vi/iu.test(text)) return targets;
    return [action, targets, consequences].join('\n');
  };
}
function planView(t, experiment, owner) {
  const card = append(t, el('section', null, 'plan'));
  const { elements: e } = owner.presentation;
  const prior = t.repair.prior;
  const milestones = experiment.milestones || [];
  const last = (...kinds) => milestones.findLast((m) => kinds.includes(m.kind) && m.summary)?.summary;
  const facts = el('div', '', 'plan-facts');
  function fact(label, text) {
    if (text) facts.append(el('small', label), el('div', text));
  }
  const proposal = last('plan_proposed');
  const failure =
    last('reproduction_completed', 'baseline_completed') || experiment.observedBehavior || t.repair.facts?.observedBehavior;
  const cause = /^(?:fix (?:the )?bug|repair)[.!]?$/i.test(e.necessity.trim()) ? undefined : e.necessity;
  const actionOnly = owner.binding?.actionKind === 'action';
  const revised =
    !actionOnly &&
    prior &&
    (prior.proposal !== proposal ||
      prior.targets !== e.targets.join(', ') ||
      (prior.action !== e.action && owner.binding?.planVersion > 1));
  const version = owner.binding?.planVersion || (prior?.version || 0) + 1;
  const heading = revised ? tr('Revised plan', 'Kế hoạch đã sửa') : tr('Repair plan', 'Kế hoạch sửa lỗi');
  const status = planHeader(card, actionOnly ? tr('Action approval', 'Duyệt hành động') : heading + ' · v' + version);
  card.append(facts);
  if (revised) {
    fact(tr('Previous approach', 'Phương án trước'), [prior.action, prior.proposal, prior.targets].join(' · '));
    fact(tr('New evidence', 'Bằng chứng mới'), last('verification_completed', 'review_completed', 'reproduction_completed'));
  }
  if (actionOnly) fact(tr('Purpose', 'Mục đích'), e.necessity);
  else fact(tr('Suspected cause', 'Nguyên nhân dự kiến'), cause);
  fact(tr('Observed failure', 'Lỗi đã ghi nhận'), failure);
  fact(revised ? tr('Updated scope', 'Phạm vi mới') : tr('Affected locations', 'Vị trí ảnh hưởng'), e.targets.join(', '));
  if (!actionOnly && proposal && proposal !== e.action && !proposal.startsWith('Fix plan proposal finished'))
    fact(tr('Proposed change', 'Thay đổi đề xuất'), proposal);
  planSteps(card, [e.action, [experiment.checkSetId, e.verificationStatus].filter(Boolean).join(' · ')]);
  card.append(el('small', e.consequences));
  const details = el('details');
  details.append(el('summary', tr('View evidence', 'Xem bằng chứng')), el('p', last('investigation_completed') || e.necessity));
  for (const page of owner.inspection.pages) details.append(el('pre', page));
  planQuestions(t, e.action, e.targets.join(', '), e.verificationStatus, e.necessity, e.consequences);
  const actions = el('div', '', 'choices');
  card.append(details, actions);
  return { status, actions, actionOnly, summary: { version, proposal, action: e.action, targets: e.targets.join(', ') } };
}
`;
