// Advisory merge timing only; readiness and human merge authority live elsewhere.
const bot = author => ['coderabbitai', 'coderabbitai[bot]'].includes(author?.login?.toLowerCase());
const completed = new Set(['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED']);

function isMinor(body) {
  // Read the severity in the header, never a severity word in the proposed fix.
  const header = typeof body === 'string' ? body.trim().split('\n')[0] : '';
  const label = header.split('|')[1] ?? header.match(/severity\s*:\s*(.*)/i)?.[1] ?? '';
  return ['minor', 'nitpick', 'trivial'].includes(label.replace(/[^a-z]/gi, '').toLowerCase());
}

/** Evaluate the first completed bot review and at most one follow-up, using thread roots as findings.
 * Resolved/outdated findings still count in their original review; replies do not create findings.
 */
export function reviewPolicy({ reviewableLines, reviews = [], threads = [] }) {
  const ordered = reviews
    .filter(review => bot(review.author) && completed.has(review.state))
    .slice()
    .sort((a, b) => (a.submittedAt ?? '').localeCompare(b.submittedAt ?? ''));
  const findings = review =>
    threads.flatMap(thread => {
      const comment = thread.comments?.nodes?.[0];
      return comment && bot(comment.author) && review.id && comment.pullRequestReview?.id === review.id ? [comment] : [];
    });
  const first = ordered[0];
  const initial = first ? findings(first) : [];
  const minor = initial.filter(comment => isMinor(comment.body)).length;
  const firstReview = first ? { head: first.commit?.oid ?? null, findings: initial.length, minor, nonMinor: initial.length - minor } : null;
  const result = (decision, secondReviewNeeded, reason) => ({ decision, reviewableLines, firstReview, secondReviewNeeded, reason });
  if (!first) return result(reviewableLines <= 1000 ? 'MERGE_WITHOUT_REVIEW' : 'WAIT_FOR_REVIEW', false, 'No completed CodeRabbit review; merge timing follows the 1,000-line boundary.');
  const needsSecond = initial.length > 5 || (reviewableLines > 1000 && (initial.length > 2 || minor !== initial.length));
  if (!needsSecond) return result('MERGE_AFTER_FIXES', false, 'First review is within the finding and size thresholds.');
  const second = ordered[1];
  if (!second) return result('SECOND_REVIEW', true, 'First review requires one additional completed review.');
  if (findings(second).length === 0) return result('MERGE_AFTER_FIXES', false, 'The additional review added no new actionable findings.');
  return result('SECOND_REVIEW', true, 'The additional review added actionable findings; fix them. No third review is required.');
}
