import { threadRecovery } from './thread-recovery.ts';
import { threadIssue } from './thread-issue.ts';
import { threadHistory } from './thread-history.ts';
import { threadQuestions } from './thread-questions.ts';
import { threadLocal } from './thread-local.ts';

// Trusted markup lives in the page template. All messages and owner data use text nodes.
export const threadClient = String.raw`
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  function el(tag, text, css) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (css) node.className = css;
    return node;
  }
  let token = '',
    project = null,
    connected = false,
    localAvailable = false,
    targets = [],
    identity = 0;
  const lang = $('lang');
  lang.value = new URLSearchParams(location.search).get('lang') === 'vi' || navigator.language.startsWith('vi') ? 'vi' : 'en';
  const tr = (en, vi) => (lang.value === 'vi' ? vi : en);
  function labels() {
    recoveryLabels();
    localLabels();
    document.documentElement.lang = lang.value;
    for (const [id, en, vi] of [
      ['newLabel', 'New thread', 'Cuộc trò chuyện mới'],
      ['projectLabel', 'Project', 'Dự án'],
      ['recent', 'Recent threads', 'Gần đây'],
      ['legacy', 'Open classic Studio', 'Mở Studio cũ'],
      ['connect', 'Connect', 'Kết nối'],
      [
        'disclosure',
        'External processing · Requests and relevant code may be sent to model providers.',
        'Xử lý bên ngoài · Yêu cầu và mã liên quan có thể được gửi đến nhà cung cấp mô hình.',
      ],
    ])
      $(id).textContent = tr(en, vi);
    for (const [id, en, vi] of [
      ['find', 'Search threads', 'Tìm cuộc trò chuyện'],
      ['prompt', 'Message Studio', 'Nhắn cho Studio'],
      ['token', 'Operator token', 'Mã truy cập'],
      ['send', 'Send', 'Gửi'],
      ['menu', 'Toggle sidebar', 'Thanh bên'],
      ['close', 'Close sidebar', 'Đóng thanh bên'],
    ]) {
      const label = tr(en, vi);
      $(id).setAttribute('aria-label', label);
      $(id).placeholder = label;
    }
    render();
  }
  function render() {
    addLocal.hidden = !connected || !localAvailable;
    $('title').textContent = current?.title || project?.name || 'Studio';
    $('scope').textContent = project?.name || tr('No project', 'Chưa có dự án');
    $('recover').hidden = !connected;
    $('operator').textContent = connected ? tr('Disconnect', 'Ngắt kết nối') : tr('Sign in', 'Đăng nhập');
    $('home').hidden = !!current;
    $('welcome').textContent = project
      ? tr('What are we working on?', 'Bạn muốn làm gì?')
      : !connected ? tr('Connect to Studio', 'Kết nối với Studio')
      : localAvailable ? tr('Add a local project or open Task recovery.', 'Thêm dự án cục bộ hoặc mở Khôi phục tác vụ.')
      : tr('No available project. Open Task recovery to inspect a local task.', 'Chưa có dự án. Mở Khôi phục tác vụ để kiểm tra tác vụ cục bộ.');
    $('auth').hidden = connected;
    $('prompt').disabled = !project || !!current?.busy || (!!current?.locked && !current.planQuestion);
    $('prompt').placeholder = current?.busy ? tr('Working…', 'Đang xử lý…')
      : current?.planQuestion ? tr('Ask about the plan…', 'Hỏi về kế hoạch…')
      : current?.resultQuestion ? tr('Ask about the fix or the tests…', 'Hỏi về bản sửa hoặc kiểm thử…')
      : $('prompt').getAttribute('aria-label');
    $('halt').hidden = !current?.stop;
    $('send').hidden = !!current?.stop;
    $('halt').title = tr('Stop repair (Esc)', 'Dừng sửa lỗi (Esc)');
    $('halt').setAttribute('aria-label', tr('Stop repair', 'Dừng sửa lỗi'));
    $('jump').textContent = tr('↓ Latest', '↓ Mới nhất');
    $('send').disabled = $('prompt').disabled || !$('prompt').value.trim();
    recent();
  }
  function reset() {
    identity++;
    connected = false;
    localAvailable = false;
    clearRecovery();
    panel.close();
    taskInput.value = '';
    token = '';
    project = null;
    clearLocal();
    targets = [];
    $('project').replaceChildren();
    $('project').disabled = true;
    clearThreads();
  }
  $('operator').onclick = () => {
    reset();
    $('token').focus();
  };
  async function request(path, body, signal) {
    // A status read may follow a terminal event. It never means work has resumed.
    const owner = body && body.action !== 'status' && threads.find(t => t.controller.signal === signal);
    setWorking(owner, true);
    try {
      return await sendRequest(path, body, signal);
    } finally {
      setWorking(owner, false);
    }
  }
  async function sendRequest(path, body, signal) {
    const response = await fetch('/api/' + path, {
      headers: { 'x-operator-token': token, 'x-studio-thread': '1', 'content-type': 'application/json' },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      signal,
      redirect: 'error',
      cache: 'no-store',
    });
    const payload = await response.json();
    if (!response.ok || !payload.ok)
      throw Object.assign(new Error('Request refused'), { status: response.status, code: payload.error?.code });
    if (path === 'conversations/targets') return { list: payload.result, local: response.headers.get('X-Studio-Local-Projects') === '1' };
    return payload.result;
  }
  $('auth').onsubmit = async e => {
    e.preventDefault();
    reset();
    const generation = identity;
    token = $('token').value.trim();
    $('token').value = '';
    try {
      const {list, local} = await request('conversations/targets');
      if (generation !== identity) return;
      if (!list.length && !local) {
        reset();
        $('notice').textContent = tr('No available project. Check Studio configuration.', 'Không có dự án khả dụng. Kiểm tra cấu hình Studio.');
        return;
      }
      localAvailable = local;
      connected = true;
      showTargets(list, 0);
    } catch (error) {
      if (generation !== identity) return;
      if (error.status === 404 && error.code === 'UNAVAILABLE') {
        connected = true;
        render();
        return;
      }
      reset();
      $('notice').textContent = [401, 403].includes(error.status)
        ? tr('Access denied. Check your operator token.', 'Truy cập bị từ chối. Kiểm tra mã truy cập.')
        : tr('No available project. Check Studio configuration.', 'Không có dự án khả dụng. Kiểm tra cấu hình Studio.');
    }
  };
  ${threadHistory}
  ${threadLocal}
  ${threadRecovery}
  ${threadQuestions}
  ${threadIssue}
  const feed = $('feed');
  $('halt').onclick = () => current?.stop?.();
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !panel.open && !(small.matches && !$('sidebar').hidden)) current?.stop?.();
  }, true);
  function latest() {
    $('jump').hidden = true;
    feed.scrollTop = feed.scrollHeight;
  }
  $('jump').onclick = latest;
  feed.onscroll = () => $('jump').hidden = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 65;
  new ResizeObserver(() => { if ($('jump').hidden) latest(); }).observe($('thread'));
  function append(t, node) {
    t.view.append(node);
    if (t === current && $('jump').hidden) latest();
    return node;
  }
  $('compose').onsubmit = async e => {
    e.preventDefault();
    const text = $('prompt').value.trim();
    if (!text || !project || $('prompt').disabled) return;
    const t = current || createThread(text);
    if (!t) return;
    $('prompt').value = '';
    $('notice').textContent = '';
    latest();
    const reply = t.planQuestion ? t.planQuestion(text) : t.resultQuestion?.(text);
    if (reply) {
      append(t, el('p', text, 'msg'));
      append(t, typeof reply === 'string' ? el('p', reply, 'talk') : reply);
      render();
      return;
    }
    delete t.resultQuestion;
    t.elapsed = 0;
    t.busy = true;
    append(t, el('p', text, 'msg'));
    render();
    try {
      if ((t.assessment || t.question?.clarification || t.revision) && /(?:https?:\/\/|github\.com\/)/i.test(text)) {
        append(t, el('p', tr(
          'Answer the pending question here, or open a new thread for this link.',
          'Trả lời câu hỏi đang chờ tại đây hoặc mở cuộc trò chuyện mới cho liên kết này.',
        )));
        return;
      }
      if (!(await issueSubmission(t,text))) await submit(t, text);
    } catch {
      if (!t.controller.signal.aborted) {
        t.pending = t.locked = true;
        append(
          t,
          el(
            'p',
            tr(
              'Outcome unknown. Check with the operator before retrying.',
              'Chưa rõ kết quả. Hãy kiểm tra với người vận hành trước khi thử lại.',
            ),
          ),
        );
      }
    } finally {
      t.busy = false;
      if (t === current) {
        render();
        if (document.activeElement === document.body) $('prompt').focus({ preventScroll: true });
      }
    }
  };
  $('prompt').onkeydown = e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      $('compose').requestSubmit();
    }
  };
  $('prompt').oninput = () => {
    $('send').disabled = !$('prompt').value.trim();
  };
  lang.onchange = labels;
  labels();
  $('token').focus();
})();
`;
