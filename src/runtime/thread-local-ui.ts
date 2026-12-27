// Present only operator-facing outcomes. A verification result grants no decision authority.
export const threadLocalUi = String.raw`
function localOutcome(result) {
  const checks = result.verification;
  if (checks) {
    const summary = checks.status === 'approval' ? tr('Approval needed for this commit.', 'Cần phê duyệt commit này.')
      : checks.status === 'committed' ? tr('Verified repair committed.', 'Đã commit bản sửa được xác minh.')
      : tr('Verification paused. Inspect the saved repair.', 'Tạm dừng xác minh. Kiểm tra tác vụ đã lưu.');
    const verdicts = (checks.assessment?.reports || []).map(report => {
      const role = report.role === 'standards' ? tr('Standards', 'Tiêu chuẩn') : tr('Spec', 'Đặc tả');
      const status = report.status === 'pass' ? tr('Passed', 'Đạt') : tr('Blocked', 'Bị chặn');
      return [role + ' · ' + status, ...report.findings.map(finding => finding.file + ':' + finding.line + ' ' + finding.message)].join(' ');
    });
    const outcome = checks.status === 'changes' ? tr('Review requested changes.', 'Cần sửa theo đánh giá.') : summary;
    const counts = typeof checks.passed === 'number' ? ' ' + checks.passed + tr(' passed · ', ' đạt · ') + checks.failed + tr(' failed', ' lỗi') : '';
    return [outcome + counts, ...verdicts].join(' — ');
  }
  if (result.status === 'saved') return tr('Progress saved. Check results are unavailable.', 'Đã lưu tiến độ. Chưa có kết quả kiểm thử.');
  if (result.status === 'denied') return tr('Repair denied. Check runner access and reopen the saved repair.', 'Từ chối sửa lỗi. Kiểm tra quyền chạy và mở lại tác vụ.');
  return ({
    'runner-unavailable': tr('Isolated runner unavailable. Restore the runner before continuing.', 'Chưa có môi trường chạy cô lập. Khôi phục trước khi tiếp tục.'),
    'checks-failed': tr('Candidate checks failed. Inspect the saved changes.', 'Kiểm thử thất bại. Kiểm tra thay đổi đã lưu.'),
    prerequisite: tr('Bug did not reproduce. Review the baseline.', 'Chưa tái hiện lỗi. Kiểm tra trạng thái ban đầu.'),
    pending: tr('Waiting for approval.', 'Chờ phê duyệt.'),
    rejected: tr('Approval rejected. Review the saved repair.', 'Đã từ chối. Xem lại tác vụ.'),
    permission: tr('Fresh permission required. Check runner access.', 'Cần cấp quyền mới. Kiểm tra quyền truy cập.'),
    exhausted: tr('Budget exhausted. Check available limits.', 'Hết ngân sách. Kiểm tra giới hạn.'),
  })[result.reason] || tr('Repair paused. Reopen the saved repair to check progress.', 'Đã tạm dừng. Mở lại tác vụ để kiểm tra tiến độ.');
}
`;
