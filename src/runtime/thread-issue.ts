// A link selects the registered issue reader. The host alone owns start and action authority.
export const threadIssue = String.raw`
async function issuePost(t, body, headers = {}) {
  const response = await fetch('/api/conversations/issues', {
    method: 'POST',
    headers: {
      ...headers,
      'x-operator-token': token,
      'content-type': 'application/json',
      'x-studio-thread': '1',
      'x-studio-selection': t.project.selection || '',
    },
    body: JSON.stringify(body),
    signal: t.controller.signal,
    redirect: 'error',
    cache: 'no-store',
  });
  const data = await response.json();
  if (!response.ok || data.status !== 'ready') {
    append(
      t,
      el(
        'section',
        tr('Action blocked. ', 'Đã chặn thao tác. ') +
          (data.reason || tr('Issue unavailable. Check access.', 'Không thể mở vấn đề. Hãy kiểm tra quyền.')),
      ),
    );
    return;
  }
  return data;
}
// Attach only through a read of the current owner receipt.
async function reopenRepair({ id, url }) {
  const existing = threads.find(t => t.liveId === id && !t.liveFailed);
  if (existing) return openThread(existing);
  const t = createThread(url);
  if (!t) return;
  t.busy = true;
  t.liveId = id;
  render();
  append(t, el('p', url, 'msg'));
  try {
    const request = { recovery: 'open', id, url };
    const view = await issuePost(t, request, { 'x-studio-read': '1' });
    if (!view) {
      t.liveFailed = t.locked = true;
      return;
    }
    const { report, key, session } = view;
    if (report.project !== t.project.issueProject || report.commit !== t.project.issueCommit || report.url !== url || session.id !== id) throw Error();
    t.issue = { key, url, digest: report.digest, commit: report.commit };
    showIssueReport(t, report, url);
    if (session.state === 'paused' || session.stage !== 'assessment') {
      const detail = session.stage === 'admission' && session.state === 'paused'
        ? tr('Admission complete', 'Đã kiểm tra điều kiện')
        : tr('Assessment complete', 'Đã đánh giá');
      append(t, el('p',detail + tr(' · Recovered session', ' · Phiên đã khôi phục')));
    }
    await issueAction(t, {}, { request, view });
  } catch {
    t.liveFailed = t.locked = true;
    if (!t.controller.signal.aborted) append(t, el('p',tr('Session unavailable. Check Task recovery.', 'Phiên không khả dụng. Kiểm tra Khôi phục tác vụ.')));
  } finally {
    t.busy = false;
    if (t === current) render();
  }
}
async function issueAction(t, action, reopened) {
  const issue = t.issue;
  const body = reopened?.request || { url: issue.url, digest: issue.digest, action };
  const headers = reopened ? {} : { 'x-studio-action': crypto.randomUUID() };
  let receipt,
    recovered = !!reopened;
  async function state() {
    const signal = t.controller.signal;
    while (!signal.aborted) {
      try {
        return await issuePost(t, body, { ...headers, 'x-studio-read': '1' });
      } catch {
        signal.throwIfAborted();
        recovered = true;
        const retry = append(t, el('button', tr('Reconnect to check status', 'Kết nối lại để kiểm tra')));
        await new Promise(resolve => {
          retry.onclick = resolve;
          signal.addEventListener('abort', resolve, { once: true });
        });
        retry.remove();
      }
    }
    signal.throwIfAborted();
  }
  try {
    receipt = reopened ? reopened.view : await issuePost(t, body, headers);
  } catch {
    t.controller.signal.throwIfAborted();
    recovered = true;
    receipt = await state();
  }
  if (!receipt?.activityId) {
    t.locked = t.pending = true;
    return;
  }
  t.liveId ??= receipt.activityId;
  const status = append(t, el('small'));
  try {
    recovered = (await questionActivity(t, receipt.activityId, status)) || recovered;
  } catch {
    t.controller.signal.throwIfAborted();
    recovered = true;
  } finally {
    status.remove();
  }
  const reply = await state();
  if (!reply) {
    t.locked = t.pending = true;
    return;
  }
  if (!reply.result || receipt.activityId !== reply.activityId) throw Error();
  const result = reply.result;
  if (result.actions && action.choice === 'approve' && !recovered && t === current) {
    const next = result.actions.find((x) => x.action.choice === 'resume');
    if (next && next.action.key === issue.key) return issueAction(t, next.action);
  }
  issue.result = result;
  t.pending = !!(result.question || result.actions?.length || result.uncertain);
  t.locked = t.pending && !result.question;
  if (result.evidence) return displayOutcome(t, result.evidence, issue.plan);
  const card = append(t, el('section'));
  const plan = result.actions?.some((x) => x.action.choice === 'reject');
  if (plan) {
    card.className = 'plan';
    card.append(
      el(
        'strong',
        issue.plan
          ? tr('Revised plan · fresh approval required', 'Kế hoạch mới · cần duyệt lại')
          : tr('Repair plan', 'Kế hoạch sửa lỗi'),
      ),
    );
    if (issue.plan) {
      const previous = el('details');
      previous.append(
        el('summary', tr('Compare previous plan', 'So sánh kế hoạch trước')),
        el('p', issue.plan.details, 'talk'),
      );
      card.append(previous);
    }
    issue.plan = { action: result.action, details: result.details };
  } else card.append(el('strong', tr('Assistant', 'Trợ lý')));
  if (plan && result.message.includes('Defect reproduced.')) card.append(el('p', tr('Defect reproduced.', 'Đã tái hiện lỗi.')));
  else card.append(el('p', result.message));
  if (result?.details) card.append(el('p', result.details, 'talk'));
  if (plan && result.inspection) {
    const evidence = el('details');
    evidence.append(el('summary', tr('View evidence', 'Xem bằng chứng')), el('pre', result.inspection));
    card.append(evidence);
  }
  for (const source of result?.sources || []) {
    const d = el('details');
    d.append(el('summary', source.label), el('small', issue.commit), el('pre', source.excerpt));
    card.append(d);
  }
  if (result.question) card.append(el('p', result.question));
  if (result.actions) {
    const buttons = el('div', null, 'choices');
    for (const option of result.actions) {
      const choice = option.action.choice;
      if (option.action.key !== issue.key || !['consent', 'cancel', 'approve', 'reject', 'resume'].includes(choice)) continue;
      const label = {
        approve: tr('Approve and continue', 'Duyệt và tiếp tục'),
        reject: tr('Reject', 'Từ chối'),
        resume: tr('Continue', 'Tiếp tục'),
      };
      const button = el('button', label[choice] || option.label, choice === 'approve' ? 'primary' : '');
      button.onclick = async () => {
        if (t !== current || t.busy || issue.result !== result || t.controller.signal.aborted) return;
        t.busy = true;
        buttons.replaceChildren(el('p', button.textContent, 'msg'));
        try {
          await issueAction(t, option.action);
        } catch {
          if (!t.controller.signal.aborted)
            append(t, el('p', tr('Check owner status before retrying.', 'Kiểm tra trạng thái trước khi thử lại.')));
        } finally {
          t.busy = false;
          if (t === current) render();
        }
      };
      buttons.append(button);
    }
    card.append(buttons);
  }
  if (t === current) $('feed').scrollTop = $('feed').scrollHeight;
}
function showIssueReport(t, report, url) {
    t.issueTitle = report.title;
    t.title = '#' + url.split('/').pop() + ' · ' + report.title.replace(/ (?!$)/, '\u2060 ');
    if (t === current) render();
    const d = append(t, el('details'));
    d.append(el('summary', report.title), el('p', report.body, 'talk'));
    for (const comment of report.comments) d.append(el('p', comment, 'talk'));
    append(t, el('small', tr('Revision ', 'Phiên bản ') + report.commit));
}
async function issueSubmission(t, text) {
  const project = t.project.issueProject;
  if (t.issue?.result?.question) {
    await issueAction(t, { kind: 'clarify', key: t.issue.key, activityId: t.issue.result.activityId, text });
    return true;
  }
  if (t.project.selection && !/(?:https?:\/\/|github\.com\/)/i.test(text)) return false;
  const match = text.match(
    /^(?:(please\s+)?(triage|explain|fix|phân loại|giải thích|sửa)(?:\s+only)?(?:\s+(?:this\s+)?issue)?[:\s]+)?(https:\/\/github\.com\/[^\s/]+\/[^\s/]+\/issues\/[1-9]\d*)$/iu,
  );
  if (!project || !match || !match[3].startsWith('https://github.com/' + project + '/issues/')) {
    append(
      t,
      el(
        'p',
        tr(
          'Select the registered GitHub project and paste its exact issue link.',
          'Chọn dự án GitHub đã đăng ký và dán đúng liên kết vấn đề.',
        ),
      ),
    );
    return true;
  }
  const url = match[3];
  const intent = match[2]?.toLowerCase();
  const kind = ['triage', 'phân loại'].includes(intent)
    ? 'triage'
    : ['explain', 'giải thích'].includes(intent)
      ? 'explain'
      : 'start';
  const status = append(t, el('p', tr('Reading issue and comments…', 'Đang đọc vấn đề và bình luận…')));
  try {
    const data = await issuePost(t, { url });
    if (!data) return true;
    const report = data.report;
    if (report.project !== project || report.commit !== t.project.issueCommit || report.url !== url) throw Error();
    showIssueReport(t, report, url);
    if (!data.automatic) {
      append(t, el('p', tr('No issue handler configured.', 'Chưa cấu hình xử lý vấn đề.')));
      return true;
    }
    delete t.question;
    const key = crypto.randomUUID();
    t.issue = { key, url, digest: report.digest, commit: report.commit };
    status.remove();
    await issueAction(t, { kind, key });
    return true;
  } finally {
    status.remove();
  }
}
`;
