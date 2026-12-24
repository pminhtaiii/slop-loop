export const threadReview = String.raw`
function outcomeReview({ steps, patch, verification, review, files, diff, checks }) {
  const details = el('details', '', 'review');
  const summary = el('summary', tr('Review changes', 'Xem thay đổi'));
  details.append(summary);
  details.ontoggle = () => {
    if (details.open && details.isConnected) details.scrollIntoView({ block: 'start' });
  };
  const heading = patch ? tr('Applied patch', 'Bản sửa đã áp dụng') : tr('Proposed patch', 'Bản sửa đề xuất');
  details.append(el('strong', heading + ' · ' + (files.join(', ') || tr('File list unavailable', 'Chưa có danh sách tệp'))));
  const code = el('pre');
  if (planText(diff?.patch)) {
    for (const line of diff.patch.split('\n')) {
      const css = /^\+(?!\+\+)/.test(line) ? 'add' : /^-(?!--)/.test(line) ? 'remove' : '';
      code.append(el('span', line + '\n', css));
    }
  } else code.textContent = tr('Diff unavailable', 'Chưa có nội dung thay đổi');
  details.append(code);
  const baseline = steps.findLast(m => m?.kind === 'investigation_completed')?.summary;
  details.append(
    el(
      'p',
      /^Baseline (reproduced|passed|failed)\b/i.test(baseline) ? baseline : tr('Baseline unavailable', 'Chưa có kết quả ban đầu'),
    ),
  );
  const result =
    verification?.outcome === 'success'
      ? tr('Verification passed', 'Đã xác minh thành công')
      : verification?.outcome === 'failure'
        ? tr('Verification failed', 'Xác minh thất bại')
        : tr('Verification unavailable', 'Chưa có kết quả xác minh');
  details.append(el('p', result + (planText(checks) ? ' · ' + checks : '')));
  for (const item of [verification, review]) if (planText(item?.summary)) details.append(el('p', item.summary));
  details.append(el('p', tr('Independent replay unavailable', 'Chưa có kết quả chạy lại độc lập')));
  return details;
}
`;
