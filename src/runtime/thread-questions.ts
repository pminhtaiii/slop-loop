import { threadTriage } from './thread-triage.ts';
import { threadIntake } from './thread-intake.ts';
import { threadRepair } from './thread-repair.ts';
// Read the authoritative answer after the admitted question activity finishes.
export const threadQuestions = String.raw`
${threadRepair}
${threadTriage}
${threadIntake}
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
  const key = t.revision?.key || crypto.randomUUID();

  const affirmative = /^(?:(?:ok(?:ay)?|yes)[, ]+)?(?:please )?(?:fix|repair) (?:it|this|that)[.!]*$/iu.test(text);
  const explicit = /^(?:fix|repair)\b/iu.test(text);
  if (!t.revision && affirmative && (!t.question?.citations?.length || t.question.clarification)) {
    append(
      t,
      el(
        'p',
        tr(
          'Which problem should I fix? Include what happened and what you expected.',
          'Bạn muốn sửa vấn đề nào? Hãy nêu kết quả thực tế và kết quả mong đợi.',
        ),
      ),
    );
    return;
  }
  const prior = t.revision || explicit || affirmative ? null : t.question;
  const q = t.question;
  const reference =
    affirmative && q && !t.revision
      ? { sessionId: q.sessionId, activityId: q.activityId, turnId: q.turnId, version: q.sessionVersion }
      : undefined;

  const status = append(t, el('p', tr('Checking request…', 'Đang kiểm tra yêu cầu…')));
  try {
    if (t.assessment || (!t.revision && /^(?:please )?triage(?:\s|:|$)/iu.test(text))) {
      t.question = null;
      return await triageThread(t, text, status);
    }
    if (!prior && !reference) t.question = null;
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
          {
            selection: t.project.selection,
            mode: 'auto',
            reference,
            text,
            version: t.revision?.version || 1,
            idempotencyKey: key,
          },
          signal,
        );
    if (clarification(t, receipt, key)) return;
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
    if (!receipt.activityId) throw Error();
    if (!receipt.sessionId) return await followRepair(t, receipt, key, status);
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
  } catch (error) {
    if (error.status !== 409) throw error;
    delete t.revision;
    t.pending = false;
    append(
      t,
      el(
        'p',
        tr(
          'Check the current project and any pending plan. Ask a fresh question or describe one repair.',
          'Kiểm tra dự án và kế hoạch đang chờ. Đặt câu hỏi mới hoặc mô tả một lỗi.',
        ),
      ),
    );
  } finally {
    status.remove();
  }
}
`;
