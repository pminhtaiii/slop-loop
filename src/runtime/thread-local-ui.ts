// Present only operator-facing outcomes. A verification result grants no decision authority.
export const threadLocalUi = String.raw`
function localOutcome(result) {
  const checks = result.verification;
  if (checks) {
    if (checks.status === 'review-paused') {
      const saved = checks.completed.map(role => role === 'standards' ? tr('Standards · Saved','Tiêu chuẩn · Đã lưu') : tr('Spec · Saved','Đặc tả · Đã lưu'));
      return [tr('Review paused.', 'Đã tạm dừng đánh giá.'), ...saved].join(' — ');
    }
    if (checks.status === 'held' && checks.reason === 'continuity') return tr('Original reviewer context unavailable. Review paused.', 'Thiếu ngữ cảnh gốc. Đã tạm dừng đánh giá.');
    if (checks.status === 'held' && checks.reason === 'review') return tr('Review paused. Reconcile saved evidence, permissions and usage before continuing.', 'Đã tạm dừng đánh giá. Kiểm tra bằng chứng, quyền và hạn mức trước khi tiếp tục.');
    if (checks.status === 'held' && checks.reason) return localOutcome({status:'held', reason:checks.reason});
    const summary = checks.status === 'approval' ? tr('Approval needed for this commit.', 'Cần phê duyệt commit này.')
      : checks.status === 'committed' ? tr('Verified repair committed.', 'Đã commit bản sửa được xác minh.')
      : tr('Verification paused. Inspect the saved repair.', 'Tạm dừng xác minh. Kiểm tra tác vụ đã lưu.');
    const verdicts = (checks.assessment?.reports || []).map(report => {
      const role = report.role === 'standards' ? tr('Standards', 'Tiêu chuẩn') : tr('Spec', 'Đặc tả');
      const status = report.status === 'pass' ? tr('Passed', 'Đạt') : tr('Blocked', 'Bị chặn');
      return [role + ' · ' + status, ...report.findings.map(finding => finding.file + ':' + finding.line + ' ' + finding.message)].join(' ');
    });
    const outcome = checks.status === 'corrected' ? tr('Correction saved. Checks pending.', 'Đã lưu bản sửa. Đang chờ kiểm thử.') : checks.status === 'changes' ? tr('Review requested changes.', 'Cần sửa theo đánh giá.') : summary;
    const counts = typeof checks.passed === 'number' ? ' ' + checks.passed + tr(' passed · ', ' đạt · ') + checks.failed + tr(' failed', ' lỗi') : '';
    const parts = [outcome + counts, ...verdicts];
    if (checks.repair) {
      const {used, limit, status} = checks.repair;
      parts.push(used + tr(' of ', ' trên ') + limit + tr(' rounds used',' lượt đã dùng'));
      const reason = {
        uncertain: tr('Previous attempt unconfirmed. Reconcile before continuing.', 'Chưa xác nhận lượt trước. Kiểm tra trước khi tiếp tục.'),
        permission: tr('Correction permission or budget unavailable.', 'Thiếu quyền hoặc ngân sách để sửa.'),
        exhausted: tr('Repair limit reached.', 'Đã hết lượt sửa.'),
        oversized: tr('Findings exceed the assignment limit.', 'Danh sách lỗi vượt giới hạn.'),
      }[status];
      if (reason) parts.push(reason);
    }
    return parts.join(' — ');
  }
  if (result.status === 'saved') return tr('Progress saved. Check results are unavailable.', 'Đã lưu tiến độ. Chưa có kết quả kiểm thử.');
  if (result.status === 'denied') return tr('Repair denied. Check runner access and reopen the saved repair.', 'Từ chối sửa lỗi. Kiểm tra quyền chạy và mở lại tác vụ.');
  return ({
    delivery: tr('Delivery unconfirmed. Check the saved receipt and branch before retrying.', 'Chưa xác nhận bàn giao. Kiểm tra biên nhận và nhánh trước khi thử lại.'),
    review: tr('Review paused. Check saved findings and permissions before continuing.', 'Đã tạm dừng đánh giá. Kiểm tra bằng chứng và quyền trước khi tiếp tục.'),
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
