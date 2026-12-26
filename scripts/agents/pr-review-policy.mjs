// Advisory merge timing only; readiness and human merge authority live elsewhere.
const bot = author => ['coderabbitai', 'coderabbitai[bot]'].includes(author?.login?.toLowerCase());
const completed = new Set(['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED']);

function isMinor(body) {
  // Read the severity in the header, never a severity word in the proposed fix.
  const header =
    typeof body === 'string'
      ? body
          .trim()
          .replace(/^<!-- coderabbit-ai-generated:v\d+ -->\s*/, '')
          .split('\n')[0]
      : '';
  if (header.startsWith('**<picture>')) {
    const severity = header.slice(header.indexOf('</picture>') + '</picture>'.length).trimStart();
    return header.includes('</picture>') && /^(Minor|Nitpick|Trivial)\*\*/i.test(severity);
  }
  const label = header.split('|')[1] ?? header.match(/severity\s*:\s*(.*)/i)?.[1] ?? '';
  return ['minor', 'nitpick', 'trivial'].includes(label.replace(/[^a-z]/gi, '').toLowerCase());
}

/** Evaluate the first completed bot review and at most one follow-up, using thread roots as findings.
 * Resolved/outdated findings still count in their original review; replies do not create findings.
 */
export function reviewPolicy({ reviewableLines, reviews = [], threads = [] }) {
  const ordered = reviews
    .filter(review => bot(review.author) && completed.has(review.state))
    // GitHub also returns empty COMMENTED events for replies on existing threads.
    .filter(review => review.state !== 'COMMENTED' || review.body !== '' || threads.some(thread => thread.comments?.nodes?.[0]?.pullRequestReview?.id === review.id))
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
  // A summary can group several concerns or repeat an inline finding. Flag it without inventing a count.
  const architectureReviews = ordered.filter(review => /^#### Architecture Findings\s*$/im.test(review.body ?? '')).map(review => review.id);
  const result = (decision, secondReviewNeeded, reason) => ({
    reviewRounds: ordered.length,
    suggestedRequests: ordered.length >= 2 ? 0 : ordered.length ? Number(secondReviewNeeded) : Number(reviewableLines > 250),
    decision,
    reviewableLines,
    firstReview,
    secondReviewNeeded,
    architectureReviews,
    reason: architectureReviews.length ? reason + ' Inspect Architecture Findings separately before handoff.' : reason,
  });
  if (!first) return result(reviewableLines <= 1000 ? 'MERGE_WITHOUT_REVIEW' : 'WAIT_FOR_REVIEW', false, 'No completed CodeRabbit review; merge timing follows the 1,000-line boundary.');
  const needsSecond = initial.length > 5 || (reviewableLines > 1000 && (initial.length > 2 || minor !== initial.length));
  if (ordered.slice(1).some(review => architectureReviews.includes(review.id)))
    return result('MANUAL_REVIEW', false, 'A follow-up contains architecture feedback. Resolve or document it before handoff. No third review is required.');
  if (!needsSecond) return result('MERGE_AFTER_FIXES', false, 'First review is within the finding and size thresholds.');
  const second = ordered[1];
  if (!second) return result('SECOND_REVIEW', true, 'First review requires one additional completed review.');
  if (findings(second).length === 0) return result('MERGE_AFTER_FIXES', false, 'The additional review added no new actionable findings.');
  return result('MANUAL_REVIEW', false, 'The additional review added actionable findings. Verify the fixes before handoff. No third review is required.');
}
