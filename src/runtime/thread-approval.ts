export const threadApproval = String.raw`
function validFeedback(value) {
  return !!value.trim() && new TextEncoder().encode(value.trim()).length <= 4096;
}
function approvalActions(t, r, owner, view) {
  const signal = t.controller.signal;
  const { status, actions } = view;
  let busy = false,
    attempted,
    receipt,
    resolved,
    versions,
    directed = false;
  function choice(label, run, primary = false) {
    const button = el('button', label, primary ? 'primary' : '');
    actions.append(button);
    button.onclick = async () => {
      if (busy || !actions.contains(button) || t.repair !== r || current !== t || signal.aborted) return;
      busy = true;
      actions.replaceChildren();
      try {
        await run();
      } catch {
        if (!signal.aborted && t.repair === r) await reconcile();
      } finally {
        busy = false;
        render();
      }
    };
    return button;
  }
  function feedbackForm() {
    choice(tr('Request changes', 'Yêu cầu sửa đổi'), async () => {
      const field = el('textarea');
      field.maxLength = 4096;
      field.placeholder = tr('What should change?', 'Cần thay đổi điều gì?');
      field.setAttribute('aria-label', field.placeholder);
      actions.append(field);
      const send = choice(tr('Send feedback', 'Gửi phản hồi'), () => decide('reject', field.value.trim()), true);
      field.oninput = () => {
        send.disabled = !validFeedback(field.value);
      };
      send.disabled = true;
      choice(tr('Cancel', 'Hủy'), async () => (attempted ? rejected() : present()));
      field.focus();
    });
  }
  function present() {
    status.textContent = tr('Awaiting approval', 'Chờ phê duyệt');
    status.title = view.actionOnly
      ? tr('Waiting for action approval', 'Đang chờ phê duyệt hành động')
      : tr('Waiting for plan approval', 'Đang chờ phê duyệt kế hoạch');
    choice(view.actionOnly ? tr('Approve action', 'Duyệt hành động') : tr('Approve plan', 'Duyệt kế hoạch'), () => decide('approve'), true);
    feedbackForm();
    choice(tr('Decline', 'Từ chối'), async () => {
      status.textContent = tr('Paused', 'Tạm dừng');
      choice(tr('Revisit plan', 'Xem lại kế hoạch'), async () => present());
      choice(tr('Confirm rejection', 'Xác nhận từ chối'), () => decide('reject'));
    });
  }
  function rejected() {
    status.textContent = tr(
      'Declined. Work is paused until you request changes.',
      'Đã từ chối. Công việc tạm dừng đến khi bạn yêu cầu sửa đổi.',
    );
    feedbackForm();
  }
  async function check() {
    const exp = await repairSnapshot(t, r);
    const now = await readDecision(t, r, owner, exp);
    const v = confirmedControl(exp, now, attempted === 'approve' ? 'approved' : 'rejected');
    if (
      resolved &&
      ((resolved.controlVersion != null && resolved.controlVersion !== now.control.version) ||
        (resolved.taskId != null && resolved.taskId !== owner.taskId) ||
        (resolved.requestVersion != null && resolved.requestVersion !== owner.presentation.requestVersion) ||
        (resolved.decisionId != null && resolved.decisionId !== owner.presentation.decisionId))
    )
      throw Error();
    if (
      owner.control.pendingDecisionId &&
      (now.control.version !== owner.control.version + 1 ||
        now.control.epoch !== owner.control.epoch + 1 ||
        now.control.pendingDecisionId !== null ||
        now.control.reasonCode !== (attempted === 'approve' ? 'developer-approved' : 'developer-rejected'))
    )
      throw Error();
    if (
      versions &&
      (versions.expectedTaskVersion !== v.expectedTaskVersion || versions.expectedControlVersion !== v.expectedControlVersion)
    )
      throw Error();
    versions = v;
    if (attempted === 'approve') {
      if (now.control.decisionRef && receipt && now.control.decisionRef !== receipt) throw Error();
      if (!receipt && now.control.mode === 'approved' && now.presentation) receipt = now.control.decisionRef;
      // A lost response has no event ID. Only the direct UC05 successor confirms this exact pending decision.
      if (!receipt && now.control.mode === 'runnable' && owner.control.pendingDecisionId) receipt = owner.control.pendingDecisionId;
      if (!planText(receipt)) throw Error();
    }
  }
  async function decide(decision, feedback) {
    delete t.planQuestion;
    render();
    status.textContent = tr('Checking the latest plan…', 'Đang kiểm tra kế hoạch mới nhất…');
    if (!attempted) {
      const exp = await repairSnapshot(t, r);
      const now = await readDecision(t, r, owner, exp);
      if (
        !validPlan(exp, now) ||
        now.control.version !== owner.control.version ||
        JSON.stringify(now.inspection) !== JSON.stringify(owner.inspection) ||
        JSON.stringify(exp.control) !== JSON.stringify(r.experiment.control)
      )
        throw Error();
      attempted = decision;
      const { presentationDigest, requestVersion } = owner.presentation;
      const result = await request(
        r.path + '/decision',
        {
          decision,
          presentationDigest,
          expectedVersion: requestVersion,
          idempotencyKey: crypto.randomUUID(),
        },
        signal,
      );
      resolved = result.decision;
      receipt = resolved?.eventRef;
      if (
        !planText(receipt) ||
        !(result.decision.outcome === 'ok' || (decision === 'reject' && result.decision.outcome === 'paused'))
      )
        throw Error();
    }
    await check();
    if (decision === 'reject' && !feedback) return rejected();
    await direct(feedback);
  }
  async function direct(feedback) {
    if (directed || signal.aborted || t.repair !== r) throw Error();
    directed = true;
    status.textContent = feedback
      ? tr('Requesting a revised plan…', 'Đang yêu cầu kế hoạch mới…')
      : tr('Approved. Continuing…', 'Đã phê duyệt. Đang tiếp tục…');
    const next = await request(
      r.path + '/continue',
      {
        ...versions,
        idempotencyKey: crypto.randomUUID(),
        ...(feedback ? { kind: 'revise', feedback } : { kind: 'resume', decisionRef: receipt }),
      },
      signal,
    );
    if (!next.activityId || next.direction?.experiment?.id !== r.experiment.id) throw Error();
    r.activityId = next.activityId;
    const progress = append(t, el('small'));
    try {
      await questionActivity(t, next.activityId, progress);
    } finally {
      progress.remove();
    }
    await advance(await repairSnapshot(t, r));
  }
  async function advance(exp) {
    if (exp.version <= r.experiment.version || exp.status === 'running') throw Error();
    status.textContent = attempted === 'approve' ? tr('Approved', 'Đã phê duyệt') : tr('Changes requested', 'Đã yêu cầu sửa đổi');
    t.repair = {
      ...r,
      experiment: exp,
      prior: view.actionOnly ? r.prior : view.summary,
      seen: new Set([...(r.seen || []), owner.presentation.presentationDigest]),
    };
    await displayRepair(t, exp);
  }
  async function reconcile() {
    try {
      const exp = await repairSnapshot(t, r);
      if (directed && exp.version > r.experiment.version) return await advance(exp);
      if (attempted && !directed) {
        await check();
        if (attempted === 'reject') return rejected();
        status.textContent = tr('Approval confirmed. Work is still paused.', 'Đã xác nhận phê duyệt. Công việc vẫn tạm dừng.');
        choice(
          tr('Continue', 'Tiếp tục'),
          async () => {
            await check();
            await direct();
          },
          true,
        );
        return;
      }
    } catch {
      // A read may also fail. Keep writes locked until the owner can confirm the result.
    }
    status.textContent = tr(
      'Status uncertain. Check the task before proceeding.',
      'Chưa rõ trạng thái. Kiểm tra lại trước khi tiếp tục.',
    );
    choice(tr('Check status', 'Kiểm tra trạng thái'), reconcile);
  }
  present();
  if (current === t) actions.scrollIntoView({ block: 'nearest' });
}
`;
