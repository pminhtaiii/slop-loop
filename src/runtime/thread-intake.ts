export const threadIntake = String.raw`
function clarification(t, receipt, key) {
  if (receipt.state !== 'clarify') {
    delete t.revision;
    t.pending = false;
    return false;
  }
  const { facts, confirmText, version } = receipt;
  t.pending = true;
  t.revision = { key, version: version + 1 };
  const missing = [];
  if (!facts.goal) missing.push(tr('the repair goal', 'mục tiêu sửa lỗi'));
  if (!facts.observedBehavior) missing.push(tr('the observed behavior', 'hành vi thực tế'));
  if (!facts.expectedBehavior) missing.push(tr('the expected behavior', 'hành vi mong đợi'));
  if (confirmText) {
    append(
      t,
      el('p', tr('Review the repair description. Send it again to confirm.', 'Kiểm tra lại mô tả sửa lỗi. Gửi lại để xác nhận.')),
    );
    if (current === t) $('prompt').value = confirmText;
    else t.draft = confirmText;
  } else append(t, el('p', tr('Please provide ', 'Vui lòng cung cấp ') + missing.join(', ') + '.'));
  return true;
}
`;
