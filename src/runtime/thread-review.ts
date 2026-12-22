export const threadReview = String.raw`
function outcomeReview({ steps, patch, verification, review, files, diff, checks }) {
  const details = el('details');
  details.append(el('summary', tr('Review', 'Xem xét')));
  details.ontoggle = () => {
    if (details.open && details.isConnected) details.scrollIntoView({ block: 'start' });
  };
  const heading = patch ? tr('Applied patch', 'Bản sửa đã áp dụng') : tr('Proposed patch', 'Bản sửa đề xuất');
  details.append(el('strong', heading + ' · ' + (files.join(', ') || tr('File list unavailable', 'Chưa có danh sách tệp'))));
  details.append(el('pre', planText(diff?.patch) ? diff.patch : tr('Diff unavailable', 'Chưa có nội dung thay đổi')));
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
