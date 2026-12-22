export const threadTriage = String.raw`
async function triageThread(t, text, status) {
  const signal = t.controller.signal;
  const previous = t.assessment;
  const path = 'conversations/triage';
  const idempotencyKey = crypto.randomUUID();
  const selection = t.project.selection;
  const payload = previous
    ? { idempotencyKey, selection, expectedVersion: previous.version, questionId: previous.questions[0].id, answers: [text] }
    : { idempotencyKey, selection, issue: { title: text.slice(0, 120), body: text } };
  const receipt = await request(
    previous ? path + '/' + encodeURIComponent(previous.triageId) + '/answers' : path,
    payload,
    signal,
  );
  status.textContent = tr('Assessing the report…', 'Đang đánh giá báo cáo…');
  await questionActivity(t, receipt.activityId, status);
  const { result } = await request(path + '/operations/' + encodeURIComponent(receipt.activityId), null, signal);
  const card = append(t, el('section'));
  if (!result || !['needs-info', 'assessed'].includes(result.status)) {
    t.pending = t.locked = true;
    card.append(
      el(
        'p',
        tr(
          'Assessment unavailable. Check the current report before retrying.',
          'Không thể đánh giá. Kiểm tra báo cáo trước khi thử lại.',
        ),
      ),
    );
    return;
  }
  card.append(el('strong', tr('Assessment · ', 'Đánh giá · ') + result.classification.value));
  for (const fact of result.assertions) card.append(el('p', fact.text));
  for (const c of result.citations) {
    const loc = c.repository;
    card.append(el('p', loc ? loc.path + ':' + loc.startLine + '–' + loc.endLine : tr('Evidence: ', 'Bằng chứng: ') + c.kind));
  }
  card.append(el('p', tr('Recommended destination: ', 'Đề xuất chuyển tới: ') + result.destination.value));
  for (const note of result.uncertainties) card.append(el('p', note));
  t.pending = result.status === 'needs-info';
  t.assessment = t.pending ? result : null;
  if (t.pending) card.append(el('p', result.questions[0].text));
}
`;
