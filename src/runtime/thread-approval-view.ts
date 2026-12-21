export const threadApprovalView = String.raw`
document.head.append(
  el(
    'style',
    [
      '.plan{border:1px solid var(--line);border-radius:16px;padding:16px;margin:18px 0;overflow-wrap:anywhere}',
      '.plan h3{margin:0 0 14px;font-size:16px}.plan dl{margin:0 0 14px;display:grid;grid-template-columns:minmax(112px,23%) 1fr;gap:8px 12px;line-height:1.4}',
      '.plan dt{font-size:13px;color:var(--dim);padding-top:2px}.plan dd{margin:0;white-space:pre-wrap;font-size:14px;min-width:0}',
      '.plan .choices{display:flex;gap:5px;flex-wrap:wrap;font-size:14px}.plan [role=status]{color:var(--dim);margin:12px 0}',
      '@media(max-width:560px){.plan dl{grid-template-columns:1fr;gap:2px}.plan dd{margin-bottom:5px}.plan .choices{font-size:13px}}.plan textarea{border:1px solid var(--line);padding:10px;margin-bottom:8px;resize:vertical}',
    ].join(''),
  ),
);
function planView(t, experiment, owner) {
  const card = append(t, el('section', null, 'plan'));
  const { elements: e } = owner.presentation;
  const prior = t.repair.prior;
  const milestones = experiment.milestones || [];
  const last = (...kinds) => milestones.findLast((m) => kinds.includes(m.kind) && m.summary)?.summary;
  const facts = el('dl');
  function fact(label, text) {
    facts.append(el('dt', label), el('dd', text || tr('Not reported', 'Chưa có thông tin')));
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
  card.append(el('h3', revised ? tr('Revised plan', 'Kế hoạch đã sửa') : e.action), facts);
  if (revised) {
    fact(tr('Previous approach', 'Phương án trước'), [prior.action, prior.proposal, prior.targets].join(' · '));
    fact(tr('New evidence', 'Bằng chứng mới'), last('verification_completed', 'review_completed', 'reproduction_completed'));
    fact(tr('Requested action', 'Hành động cần duyệt'), e.action);
  }
  if (actionOnly) fact(tr('Purpose', 'Mục đích'), e.necessity);
  else fact(tr('Suspected cause', 'Nguyên nhân dự kiến'), cause);
  fact(tr('Observed failure', 'Lỗi đã ghi nhận'), failure);
  fact(revised ? tr('Updated scope', 'Phạm vi mới') : tr('Affected locations', 'Vị trí ảnh hưởng'), e.targets.join(', '));
  if (!actionOnly && proposal && proposal !== e.action && !proposal.startsWith('Fix plan proposal finished'))
    fact(tr('Proposed change', 'Thay đổi đề xuất'), proposal);
  fact(tr('Checks', 'Kiểm tra'), [experiment.checkSetId, e.verificationStatus].filter(Boolean).join(' · '));
  fact(tr('Impact', 'Tác động'), e.consequences);
  const details = el('details');
  details.append(el('summary', tr('View evidence', 'Xem bằng chứng')), el('p', last('investigation_completed') || e.necessity));
  for (const page of owner.inspection.pages) details.append(el('pre', page));
  const status = el('p');
  status.setAttribute('role', 'status');
  const actions = el('div', '', 'choices');
  card.append(details, status, actions);
  return { status, actions, actionOnly, summary: { proposal, action: e.action, targets: e.targets.join(', ') } };
}
`;
