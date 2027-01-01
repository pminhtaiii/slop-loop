import { toolLabels } from './repair-tools.ts';

const vietnameseToolLabels: Record<keyof typeof toolLabels, string> = {
  'read-file': 'Đang đọc tệp',
  'list-dir': 'Đang liệt kê thư mục',
  'search-code': 'Đang tìm mã',
  'run-command': 'Đang chạy lệnh',
  'run-check': 'Đang kiểm tra',
  'inspect-diff': 'Đang xem thay đổi',
  'apply-patch': 'Đang áp dụng bản vá',
};

// A call belongs to the message interval where it settles. A new interval must
// not lose a still-running start, even when another call already finished.
export const threadTimeline = String.raw`
function toolTimeline(t, live) {
  const operations = ${JSON.stringify(toolLabels)};
  const calls = new Map();
  const vietnamese = ${JSON.stringify(vietnameseToolLabels)};
  let group, experiment, partial = false;
  function gap() {
    if (partial) return;
    partial = true;
    if (group) refresh();
  }
  function add(call) {
    if (!group) {
      const fold = append(t, el('details', '', 'trace'));
      const summary = el('summary');
      const list = el('ol');
      fold.append(summary, list);
      const elapsed = el('small');
      fold.append(elapsed);
      group = { fold, summary, list, elapsed, completed: 0 };
    }
    group.list.append(call.row);
    refresh();
  }
  function refresh() {
    const n = group.completed;
    group.summary.textContent = n === 0 ? tr('Activity', 'Hoạt động')
      : tr(n + (n === 1 ? ' action completed' : ' actions completed'), n + ' thao tác đã hoàn tất');
    if (n && partial) group.summary.append(tr(' · observed', ' · đã ghi nhận'));
  }
  function active() {
    return [...calls.values()].filter(call => call.active);
  }
  function record(d) {
    if (!Object.hasOwn(operations, d.operation) || !d.experimentId || d.experimentId !== experiment ||
      !Number.isSafeInteger(d.invocation) || d.invocation < 1 || !Number.isSafeInteger(d.at)) return;
    const label = tr(operations[d.operation], vietnamese[d.operation]);
    const call = calls.get(d.invocation);
    if (d.phase === 'start') {
      if (call) return;
      const row = el('li', label + ' · ' + new Date(d.at).toLocaleTimeString());
      const entry = { row, label, at: d.at, active: true, operation: d.operation, role: d.role };
      calls.set(d.invocation, entry);
      add(entry);
    } else if (call?.active && call.operation === d.operation && call.role === d.role && d.at >= call.at && ['end', 'error'].includes(d.phase)) {
      call.active = false;
      call.row.append(' · ' + (d.at - call.at) + ' ms');
      if (d.phase === 'end') group.completed++;
      if (d.phase === 'error') {
        call.row.append(tr(' · Failed', ' · Thất bại'));
        append(t, el('p', tr('Tool failed: ', 'Công cụ thất bại: ') + label));
      }
      refresh();
    }
  }
  function unresolved() {
    for (const call of active()) {
      call.active = false;
      call.row.append(tr(' · Unresolved', ' · Chưa rõ kết quả'));
    }
  }
  function moveGroupToEnd() {
    // Preserve focus and expansion when carrying pending calls past a message.
    if (group && group.fold.nextSibling) {
      if (t.view.moveBefore) t.view.moveBefore(group.fold, null);
      else t.view.append(group.fold);
    }
  }
  return {
    unresolved,
    gap,
    observe(ev, d) {
      if (d.experimentId && (ev.stage === 'experiment_started' || ev.stage === 'resumed')) {
        if (experiment && experiment !== d.experimentId) return;
        experiment = d.experimentId;
        if (ev.stage === 'resumed') {
          unresolved();
          calls.clear();
        }
      }
      if (ev.stage === 'tool_partial') {
        gap();
        append(t, el('p', tr('Partial history. Some tool events are missing.', 'Lịch sử chưa đầy đủ. Thiếu dữ liệu công cụ.')));
      }
      if (ev.stage === 'tool') record(d);
    },
    update(status, seconds) {
      const label = active().at(-1)?.label;
      const text = label ? label + '…' : status || tr('Working…', 'Đang xử lý…');
      if (live.textContent !== text) live.textContent = text;
      if (group) group.elapsed.textContent = tr('Elapsed', 'Đã qua') + ' · ' + seconds + 's';
    },
    show() {
      moveGroupToEnd();
      const before = group?.fold ?? null;
      if (!live.parentNode || live.nextSibling !== before) t.view.insertBefore(live, before);
      live.hidden = false;
    },
    boundary() {
      if (!group) return;
      const pending = active();
      if (pending.length && pending.length === group.list.childElementCount) {
        // A stop receipt hides live activity before the last result can arrive.
        moveGroupToEnd();
        return;
      }
      for (const call of pending) call.row.remove();
      if (!group.list.childElementCount) group.fold.remove();
      group = null;
      for (const call of pending) add(call);
    },
  };
}
`;
