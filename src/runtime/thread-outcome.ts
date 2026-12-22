import { threadReview } from './thread-review.ts';
export const threadOutcome = String.raw`
${threadReview}
function outcomeEvidence(exp) {
  const steps = Array.isArray(exp.milestones) ? exp.milestones : [];
  let patch,
    verification,
    review,
    delivery,
    interrupted = false;
  for (const step of steps) {
    switch (step?.kind) {
      case 'patch_applied':
        patch = step.outcome === 'success' ? step : null;
        verification = review = delivery = null;
        break;
      case 'verification_completed':
        verification = patch ? step : null;
        review = delivery = null;
        break;
      case 'review_completed':
        review = verification?.outcome === 'success' ? step : null;
        delivery = null;
        break;
      case 'task_completed':
        delivery =
          review?.outcome === 'success' && step.outcome === 'success' && step.summary === 'Task completed with current evidence';
        break;
      case 'task_failed':
      case 'task_interrupted':
      case 'budget_exhausted':
        interrupted = true;
        delivery = null;
        break;
      default:
        patch = verification = review = delivery = null;
    }
  }
  const diff = exp.workflowReport?.diff ?? exp.diff;
  const files = Array.isArray(diff?.changedFiles) ? diff.changedFiles.filter(planText) : [];
  const checks = exp.submission?.checkSetId ?? exp.checkSetId;
  const confirmed =
    !interrupted &&
    exp.status === 'completed' &&
    delivery &&
    review.summary === 'Reviewer accepted patch' &&
    verification.summary === 'All verification checks passed' &&
    (exp.pilotEvidence === undefined || exp.pilotEvidence === 'Delivery confirmed');
  return { steps, patch, verification, review, confirmed, diff, files, checks };
}
function outcomeBlocker(exp, { steps, patch, verification, review }) {
  const last =
    review?.outcome === 'success'
      ? tr('Review accepted', 'Đã chấp nhận bản sửa')
      : verification?.outcome === 'success'
        ? tr('Verification passed', 'Xác minh thành công')
        : patch
          ? tr('Patch applied', 'Đã áp dụng bản sửa')
          : steps.some(m => m?.kind === 'plan_approved' && m.outcome === 'success')
            ? tr('Plan approved', 'Đã duyệt kế hoạch')
            : steps.some(m=>m?.kind==='investigation_completed'&&m.outcome==='success'&&m.summary==='Baseline reproduced and test protection digest computed')?tr('Defect reproduced','Đã tái hiện lỗi'): tr('Repair started', 'Đã bắt đầu sửa');
  const stopped = steps.findLast(
    m => m?.kind === 'task_failed' || m?.kind === 'budget_exhausted' || m?.kind === 'task_interrupted',
  );
  let reason = tr(
    'Delivery unconfirmed. Check the owner state before retrying.',
    'Chưa xác nhận bàn giao. Kiểm tra trạng thái tác vụ trước khi thử lại.',
  );
  if (/rate[ _-]?limit|\b429\b/i.test(stopped?.summary || exp.reasonCode || '')) {
    reason = tr(
      'Rate limit reached. Wait for the limit to reset and check the task before retrying.',
      'Đã đạt giới hạn yêu cầu. Chờ đặt lại giới hạn và kiểm tra tác vụ trước khi thử lại.',
    );
  } else if (review?.outcome === 'failure') {
    reason = tr(
      'Review rejected the patch. Inspect the findings before revising the plan.',
      'Bản sửa bị từ chối. Xem nhận xét trước khi sửa lại kế hoạch.',
    );
  } else if (verification?.outcome === 'failure') {
    reason = tr(
      'Verification failed. Inspect the failing checks before revising the patch.',
      'Xác minh thất bại. Xem các kiểm tra bị lỗi trước khi sửa lại.',
    );
  } else if (exp.status !== 'completed') {
    reason =
      (planText(stopped?.summary) ? stopped.summary : tr('Repair incomplete.', 'Bản sửa chưa hoàn tất.')) +
      ' ' +
      tr('Check the owner state before retrying.', 'Kiểm tra trạng thái tác vụ trước khi thử lại.');
  }
  return last + '. ' + reason;
}
function displayOutcome(t, exp, prior) {
  const evidence = outcomeEvidence(exp);
  const { confirmed, files, checks } = evidence;
  const message = el('section');
  const duration = Math.max(1, Math.round(t.elapsed / 1000));
  message.append(el('div', t.elapsed ? tr('Worked for ', 'Đã làm việc trong ') + duration + 's' : tr('Run summary', 'Tóm tắt'), 'done'));
  if (confirmed) {
    const action = prior?.action || prior?.proposal || t.repair?.facts?.goal || tr('Applied the repair', 'Đã áp dụng bản sửa');
    const where = files.length
      ? files.slice(0, 3).join(', ') + (files.length > 3 ? '…' : '')
      : prior?.targets
        ? tr('Approved scope: ', 'Phạm vi đã duyệt: ') + prior.targets
        : tr('File list unavailable', 'Chưa có danh sách tệp');
    message.append(
      el(
        'p',
        tr('Delivered locally. ', 'Đã bàn giao cục bộ. ') +
          action +
          ' · ' +
          where +
          '. ' +
          tr('Checks passed', 'Các kiểm tra đã đạt') +
          (planText(checks) ? ' (' + checks + ')' : '') +
          tr('. The reviewer accepted the patch.', '. Người đánh giá đã chấp nhận bản sửa.'),
        'talk',
      ),
    );
  } else {
    if (exp.status === 'completed') t.locked = t.pending = true;
    message.append(el('p', outcomeBlocker(exp, evidence), 'talk'));
  }
  const hasEvidence =
    files.length || planText(evidence.diff?.patch) ||
    evidence.steps.some(step => ['investigation_completed', 'patch_applied', 'verification_completed', 'review_completed'].includes(step?.kind));
  if (hasEvidence) message.append(outcomeReview(evidence));
  if (confirmed) {
    t.resultQuestion = text => {
      const question = text.toLowerCase().replace(/[.?!]+$/, '').trim();
      if (/^(?:(?:show|review|see)(?: me)? (?:the )?)?(?:diff|patch|changes|changed files|files changed)$|^(?:what changed|which files changed|xem thay đổi|tệp nào đã thay đổi)$/.test(question))
        return outcomeReview(evidence);
      if (/^(?:(?:which|what) )?(?:tests|checks)(?: passed| did you run| were run)?$|^(?:did (?:the )?(?:tests|checks) pass|kết quả kiểm tra)$/.test(question))
        return [checks, evidence.verification.summary, evidence.review.summary].filter(Boolean).join(' · ');
      if (/^(?:what did you fix|summarize the fix|tóm tắt bản sửa)$/.test(question)) return message.querySelector('.talk').textContent;
    };
  }
  append(t, message);
}
`;
