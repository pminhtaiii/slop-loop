export const threadLiveControl = String.raw`
const liveRepairs = $('live-repairs');
let liveTimer, liveRequest, liveSnapshot;
function stopLiveRecovery() {
  clearTimeout(liveTimer);
  liveRequest?.abort();
  liveRequest = liveSnapshot = undefined;
  liveRepairs.replaceChildren();
}
function showLiveRepair(session) {
  const { id, url, stage, state, revision } = session;
  const card = el('section');
  const stageName = {
    assessment: tr('Assessment', 'Đánh giá'),
    checking: tr('Authority check', 'Kiểm tra quyền'),
    admission: tr('Admission', 'Kiểm tra điều kiện'),
    execution: tr('Isolated repair', 'Sửa trong môi trường riêng'),
  }[stage];
  const paused = state === 'paused';
  const pending = state === 'pending';
  const label = state === 'waiting' ? tr('Awaiting approval', 'Chờ phê duyệt')
    : state === 'approved' ? tr('Awaiting continuation', 'Chờ tiếp tục')
    : state === 'completed' ? tr('Repair delivered', 'Đã bàn giao')
    : paused ? tr('Repair paused', 'Đã tạm dừng sửa lỗi')
    : pending ? tr('Pause requested', 'Đã yêu cầu tạm dừng')
    : tr('Repair in progress', 'Đang sửa lỗi');
  card.append(el('strong', label), el('p', url));
  const detail = paused ? tr(' complete. Waiting for you to resume.', ' hoàn tất. Đang chờ tiếp tục.')
    : pending ? tr(' still in progress. The next step is on hold.', ' vẫn đang thực hiện. Bước tiếp theo bị tạm dừng.')
    : tr(' in progress.', ' đang thực hiện.');
  if (stageName) card.append(el('p', stageName + detail));
  if (!pending && ['assessment','admission'].includes(stage)) {
    const button = el('button', paused ? tr('Resume repair', 'Tiếp tục sửa lỗi') : tr('Pause repair', 'Tạm dừng sửa lỗi'), 'primary');
    button.type = 'button';
    button.onclick = () => {
      if (!liveRepairs.contains(button)) return;
      stopLiveRecovery();
      liveRepairs.textContent = tr('Checking repair…', 'Đang kiểm tra…');
      refreshLive({ recovery: paused ? 'resume' : 'pause', id, revision });
    };
    card.append(button);
  }
  const open = el('button', tr('Open session', 'Mở phiên'), 'secondary');
  open.type = 'button';
  open.onclick = () => {
    if (!liveRepairs.contains(open)) return;
    panel.close();
    reopenRepair(session);
  };
  card.append(open);
  liveRepairs.append(card);
}
async function refreshLive(body = { recovery: 'list' }) {
  if (!panel.open || !project?.issueProject) return;
  const selected = project;
  const request = new AbortController();
  liveRequest = request;
  try {
    const response = await fetch('/api/conversations/issues', {
      method: 'POST', redirect: 'error', cache: 'no-store',
      headers: {'x-operator-token': token, 'content-type': 'application/json', 'x-studio-thread': '1', 'x-studio-selection': selected.selection || ''},
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(10000)]),
      body: JSON.stringify(body),
    });
    const data = await response.json();
    if (request !== liveRequest || selected !== project || !panel.open) return;
    if (!response.ok || data.status !== 'ready' || !Array.isArray(data.sessions)) throw Error();
    const snapshot = JSON.stringify(data.sessions);
    if (snapshot !== liveSnapshot) {
      liveRepairs.replaceChildren();
      for (const session of data.sessions) showLiveRepair(session);
      if (!data.sessions.length && liveSnapshot && liveSnapshot !== '[]')
        liveRepairs.textContent = tr('Live control ended. Check the thread for the latest result.', 'Điều khiển đã kết thúc. Xem kết quả trong cuộc trò chuyện.');
      liveSnapshot = snapshot;
    }
    liveTimer = setTimeout(refreshLive, 800);
  } catch {
    if (request !== liveRequest || selected !== project || !panel.open) return;
    stopLiveRecovery();
    liveRepairs.textContent = tr('Live status unknown. Reopen Task recovery to check.', 'Chưa rõ trạng thái. Mở lại để kiểm tra.');
  }
}
`;
