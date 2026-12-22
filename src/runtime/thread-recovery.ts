import { threadLiveControl } from './thread-live-control.ts';
import { taskActivityScript } from './studio-task-activity.ts';

/** Controls belong to the local task store. Never infer a task from a chat, project or experiment ID. */
export const threadRecovery = String.raw`
${taskActivityScript}
const panel = $('recovery');
const taskInput = $('recovery-id');
const facts = $('recovery-facts');
const controls = $('recovery-controls');
const feedback = $('recovery-status');
${threadLiveControl}
let activeRecovery;
function clearRecovery() {
  activeRecovery?.abort();
  activeRecovery = null;
  controls.replaceChildren();
  facts.replaceChildren();
  feedback.textContent = '';
  taskInput.disabled = $('inspect-task').disabled = false;
}
function recoveryLabels() {
  $('recovery-label').textContent = $('recovery-title').textContent = tr('Task recovery', 'Khôi phục tác vụ');
  $('recovery-scope').textContent = tr(
    'Local task store · Inspect a saved task before changing its state.',
    'Kho tác vụ cục bộ · Kiểm tra tác vụ đã lưu trước khi thay đổi trạng thái.',
  );
  $('recovery-close').setAttribute('aria-label', tr('Close task recovery', 'Đóng khôi phục tác vụ'));
  $('recovery-id-label').textContent = tr('Task ID', 'Mã tác vụ');
  $('inspect-task').textContent = tr('Inspect task', 'Kiểm tra tác vụ');
}
$('recover').onclick = () => {
  if (small.matches) dismiss();
  panel.showModal();
  refreshLive();
  taskInput.focus();
};
$('recovery-close').onclick = () => panel.close();
panel.onclose = () => { stopLiveRecovery(); clearRecovery(); };
taskInput.oninput = clearRecovery;
$('recovery-form').onsubmit = (e) => {
  e.preventDefault();
  if (!activeRecovery) runRecovery('inspect');
};
function showRecovery(view, taskId) {
  if (view.failed) {
    feedback.textContent = view.summary;
    return;
  }
  if (!view.version || !Array.isArray(view.actions) || !Array.isArray(view.details) || typeof view.summary !== 'string') throw Error();
  const badge = el('strong', view.summary, 'recovery-state');
  facts.append(badge);
  for (const line of view.details) {
    facts.append(el('p', line));
    const progress = /^(\d+) of (\d+) steps done/.exec(line);
    if (progress && Number(progress[2]) > 0) {
      const meter = el('progress');
      meter.max = Number(progress[2]);
      meter.value = Number(progress[1]);
      meter.setAttribute('aria-label', tr('Completed steps', 'Các bước đã hoàn thành'));
      facts.append(meter);
    }
  }
  for (const [name, label] of [
    ['pause', tr('Pause task', 'Tạm dừng tác vụ')],
    ['resume', tr('Resume task', 'Tiếp tục tác vụ')],
    ['compact', tr('Progress summary', 'Tóm tắt tiến độ')],
  ]) {
    if (!view.actions.includes(name)) continue;
    const button = el('button', label, name === 'compact' ? 'secondary' : 'primary');
    button.type = 'button';
    button.onclick = () => {
      if (!activeRecovery && controls.contains(button) && taskInput.value.trim() === taskId) runRecovery(name, view.version);
    };
    controls.append(button);
  }
}
async function runRecovery(action, version) {
  clearRecovery();
  const taskId = taskInput.value.trim();
  const controller = new AbortController();
  activeRecovery = controller;
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]);
  const headers = { 'x-operator-token': token, 'content-type': 'application/json' };
  taskInput.disabled = $('inspect-task').disabled = true;
  feedback.textContent = tr('Checking task state…', 'Đang kiểm tra tác vụ…');
  try {
    const start = await fetch('/api/studio', {
      method: 'POST',
      headers,
      signal,
      redirect: 'error',
      body: JSON.stringify({ workflow: 'UC-04', taskId, action, version }),
    });
    if (start.status !== 202) {
      if (start.status >= 500) throw Error();
      if (activeRecovery === controller)
        feedback.textContent =
          start.status === 409
            ? tr('Task busy. Inspect again shortly.', 'Tác vụ đang bận. Hãy kiểm tra lại sau.')
            : tr('Request refused. Check the task ID and access.', 'Yêu cầu bị từ chối. Kiểm tra mã tác vụ và quyền truy cập.');
      return;
    }
    const { activityId } = await start.json();
    if (!/^[a-f0-9-]{36}$/.test(activityId)) throw Error();
    const path = '/api/activity/' + activityId;
    await readActivity(path, activityId, 'UC-04', headers, signal, () => {});
    const result = await fetch(path + '/result', { headers, signal, cache: 'no-store', redirect: 'error' });
    if (!result.ok) throw Error();
    const view = await result.json();
    signal.throwIfAborted();
    if (activeRecovery !== controller || !panel.open) return;
    feedback.textContent = '';
    showRecovery(view, taskId);
  } catch {
    if (activeRecovery === controller) {
      controls.replaceChildren();
      facts.replaceChildren();
      feedback.textContent = tr(
        'Outcome unknown. Inspect the task again before continuing.',
        'Chưa rõ kết quả. Kiểm tra lại tác vụ trước khi tiếp tục.',
      );
    }
  } finally {
    if (activeRecovery === controller) {
      activeRecovery = null;
      taskInput.disabled = $('inspect-task').disabled = false;
      if (panel.open) $('inspect-task').focus();
    }
  }
}
`;
