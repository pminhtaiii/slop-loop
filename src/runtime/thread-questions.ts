// Read the authoritative answer after the admitted question activity finishes.
export const threadQuestions = String.raw`
async function questionActivity(t, id, status) {
  const response = await fetch('/api/activity/' + encodeURIComponent(id), {
    headers: { 'x-operator-token': token },
    signal: t.controller.signal,
    redirect: 'error',
  });
  if (!response.ok || !response.body) throw Error();
  let buffer = '',
    seq = 0;
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    const frames = buffer.split('\n\n');
    buffer = frames.pop();
    for (const frame of frames) {
      const data = frame.split('\n').find(line => line.startsWith('data:'));
      if (!data) continue;
      const ev = JSON.parse(data.slice(5));
      if (ev.activityId !== id || ev.sequence !== ++seq) throw Error();
      if (ev.stage === 'retrieval-started')
        status.textContent = tr('Retrieving repository evidence…', 'Đang tìm bằng chứng trong kho mã…');
      if (['completed', 'waiting', 'failed'].includes(ev.kind)) return;
    }
  }
  throw Error();
}
function answer(t, snap, revision) {
  const card = append(t, el('section'));
  card.append(el('strong', tr('Assistant', 'Trợ lý')));
  if (snap.clarification) {
    card.append(el('p', snap.clarification.question, 'talk'));
    return;
  }
  if (snap.status !== 'completed' || !['answer', 'answered'].includes(snap.kind) || !snap.citations?.length) {
    card.append(
      el(
        'p',
        tr(
          'No cited answer available. Check access or narrow your question.',
          'Chưa có câu trả lời kèm nguồn. Kiểm tra quyền hoặc thu hẹp câu hỏi.',
        ),
      ),
    );
    return;
  }
  card.append(el('p', snap.answer, 'talk'));
  for (const c of snap.citations) {
    const source = el('details');
    const range = c.path + ':' + c.startLine + (c.endLine === c.startLine ? '' : '–' + c.endLine);
    source.append(
      el('summary', range),
      el('small', tr('Revision ', 'Phiên bản ') + revision),
      c.excerpt ? el('pre', c.excerpt) : el('p', tr('Excerpt unavailable', 'Không có đoạn trích')),
    );
    card.append(source);
  }
  for (const note of snap.limitations) card.append(el('p', note));
}
async function submit(t, text) {
  const signal = t.controller.signal;
  const key = crypto.randomUUID();
  const prior = t.question;
  const status = append(t, el('p', tr('Checking request…', 'Đang kiểm tra yêu cầu…')));
  try {
    const receipt = prior
      ? await request(
          'conversations/questions/' +
            encodeURIComponent(prior.sessionId) +
            '/tasks/' +
            encodeURIComponent(prior.taskId) +
            '/turns',
          {
            question: text,
            expectedSessionVersion: prior.sessionVersion,
            expectedTurnId: prior.turnId,
            idempotencyKey: key,
            clarificationId: prior.clarification?.clarificationId,
          },
          signal,
        )
      : await request(
          'conversations/intake',
          { selection: t.project.selection, mode: 'auto', text, version: 1, idempotencyKey: key },
          signal,
        );
    if (receipt.state === 'manual' || receipt.state === 'cancelled') {
      append(
        t,
        el(
          'p',
          tr(
            'Request unavailable. Check the selected project and provide more detail.',
            'Không thể xử lý. Kiểm tra dự án đã chọn và cung cấp thêm chi tiết.',
          ),
        ),
      );
      return;
    }
    if (!receipt.sessionId || !receipt.activityId) throw Error();
    await questionActivity(t, receipt.activityId, status);
    const snap = await request('conversations/questions/' + encodeURIComponent(receipt.sessionId), null, signal);
    if (
      snap.sessionId !== receipt.sessionId ||
      snap.activityId !== receipt.activityId ||
      (!['completed', 'awaiting-clarification'].includes(snap.status) && !snap.clarification)
    )
      throw Error();
    t.question = snap;
    t.pending = !!snap.clarification;
    answer(t, snap, t.project.revision);
  } finally {
    status.remove();
  }
}
`;
