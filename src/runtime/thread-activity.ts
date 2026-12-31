import { threadPreview } from './thread-preview.ts';
import { threadTimeline } from './thread-timeline.ts';
export const threadActivity = String.raw`
${threadPreview}
${threadTimeline}
function observeThread(t, id, status) {
  const draft = specialistDraft(t, id);
  const started = performance.now();
  const live = el('span', '', 'live');
  const timeline = toolTimeline(t, live);
  let investigation, settled = false;
  const update = () => timeline.update(status.textContent, Math.floor((performance.now() - started) / 1000));
  const clock = setInterval(update, 1000);
  status.hidden = true;
  const stop = el('p');
  let stopping = false;
  update();
  function control() {
    const intake = t.intake;
    if (!intake?.canStop || intake.id !== id) {
      stop.textContent = tr(
        'This host cannot stop this run. Leaving keeps it running.',
        'Máy chủ chưa hỗ trợ dừng. Tác vụ vẫn chạy khi rời đi.',
      );
    } else {
      t.stop = async () => {
        if (t !== current || stopping || t.controller.signal.aborted) return;
        delete t.stop;
        render();
        stopping = true;
        draft.disconnect();
        stop.textContent = tr('Stop requested. Waiting for confirmation…', 'Đã yêu cầu dừng. Đang chờ xác nhận…');
        const signal = AbortSignal.any([t.controller.signal, AbortSignal.timeout(15000)]);
        const result = await request(
          'conversations/intake',
          { idempotencyKey: intake.key, action: 'stop' },
          signal,
        ).catch(() => null);
        const outcome = result?.activityId === id ? result.outcome : null;
        if (outcome === 'stopped' || outcome === 'completed') settle();
        stop.textContent =
          outcome === 'stopped'
            ? tr('Host confirmed stop. Earlier changes may remain.', 'Đã dừng. Thay đổi trước đó có thể vẫn còn.')
            : outcome === 'completed'
              ? tr('Work completed before the stop took effect.', 'Công việc đã hoàn thành trước khi dừng.')
              : tr('Stop unconfirmed. Work may continue.', 'Chưa xác nhận dừng. Công việc có thể tiếp tục.');
      };
      if (t === current) render();
    }
    append(t, stop);
  }
  function settle() {
    settled = true;
    live.remove();
    timeline.unresolved();
    clearInterval(clock);
  }
  return {
    ...draft,
    disconnect() {
      draft.disconnect();
      live.remove();
    },
    frame(frame, cursor) {
      draft.frame(frame, cursor);
      if (live.parentNode) timeline.show();
    },
    gap: timeline.gap,
    event(ev) {
      try {
        const d = ev.details || {};
        if (!stopping) draft.observe(ev, d);
        if(['issue-triage','issue-action','assessment','admission','decision','continuation'].includes(ev.stage))status.textContent=ev.summary;
        if(ev.kind==='waiting'&&ev.summary==='Awaiting input.')return;
        if(ev.stage==='issue-ended')return;
        if (ev.stage === 'specialist_interrupted')
          append(
            t,
            el(
              'p',
              tr(
                'Specialist turn interrupted. Check the repair host before retrying.',
                'Lượt xử lý bị gián đoạn. Kiểm tra máy chủ trước khi thử lại.',
              ),
            ),
          );
        if (ev.stage === 'retrieval-started')
          status.textContent = tr('Retrieving repository evidence…', 'Đang tìm bằng chứng trong kho mã…');
        if ((ev.stage === 'experiment_started' || ev.stage === 'resumed') && !stop.parentNode) control();
        timeline.observe(ev, d);
        if (ev.stage === 'confirmed_transition' && d.experimentId && d.role === 'runtime') {
          if (['Investigation finished; recorded baseline evidence.', 'A fix plan was proposed.'].includes(ev.summary)) {
            if (!investigation) {
              investigation = append(t, el('details', '', 'trace'));
              investigation.append(el('summary', tr('Investigation', 'Điều tra')));
            }
            investigation.append(el('p', ev.summary));
            return;
          }
          const line = append(t, el('p', '', 'subtle'));
          line.append(el('strong', tr('System', 'Hệ thống')), ' · ' + ev.summary);
        }
        if (ev.stage === 'commentary' && d.experimentId) {
          const line = append(t, el('p', '', 'talk'));
          line.append(el('strong', d.speaker), ' · ' + ev.summary);
          timeline.boundary();
        }
        const check = /^(baseline|verification)_(\d+)_(preparing|validating|pass|fail|error|timeout|not-run)$/.exec(
          ev.stage,
        );
        if (check) {
          const name =
            check[1] === 'baseline'
              ? tr('Baseline check', 'Kiểm tra ban đầu')
              : tr('Verification check', 'Kiểm tra xác minh');
          const note = name + ' ' + check[2] + ' · ' + check[3];
          status.textContent = note;
          if (['fail', 'error', 'timeout', 'not-run'].includes(check[3])) append(t, el('p', note));
        } else if (ev.stage === 'workspace_failed') {
          append(
            t,
            el('p', tr('Workspace setup failed. Check the repair host.', 'Không thể tạo môi trường. Kiểm tra máy chủ.')),
          );
        } else if (['failed', 'waiting'].includes(ev.kind) || d.outcome === 'failure') {
          append(t, el('p', ev.summary));
        }
      } finally {
        update();
        if (['completed', 'failed', 'waiting'].includes(ev.kind)) settle();
        else if (ev.stage === 'specialist_interrupted') live.remove();
        else if (!settled) timeline.show();
      }
    },
    close() {
      t.elapsed = (t.elapsed || 0) + performance.now() - started;
      settle();
      status.hidden = false;
      delete t.stop;
      if (t === current) render();
      draft.disconnect();
      if (!stopping) stop.remove();
    },
  };
}
`;
