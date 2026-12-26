import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewPolicy } from '../../scripts/agents/pr-review-policy.mjs';
import { observeReviewPolicy, query } from '../../scripts/agents/pr-workflow-review-policy.mjs';
import { workflowSummary } from '../../scripts/agents/pr-workflow.mjs';
import { checkout } from './support/pr-workflow-fixture.mjs';

const author = { login: 'coderabbitai' };
const review = (id, fields = {}) => ({ id, author, state: 'COMMENTED', submittedAt: `2026-12-0${id}T00:00:00Z`, commit: { oid: `head-${id}` }, ...fields });
const thread = (id, label, fields = {}) => ({ comments: { nodes: [{ author, body: `_⚠️ Potential issue_ | _🟡 ${label}_\n\nFix this.`, pullRequestReview: { id }, ...fields }] } });
const evaluate = (reviewableLines, labels) => reviewPolicy({ reviewableLines, reviews: [review('1')], threads: labels.map(label => thread('1', label)) });

for (const reviewableLines of [1000, 1001]) {
  for (const [labels, small, large] of [
    [[], 'MERGE_AFTER_FIXES', 'MERGE_AFTER_FIXES'],
    [['Minor'], 'MERGE_AFTER_FIXES', 'MERGE_AFTER_FIXES'],
    [['Minor', 'Nitpick'], 'MERGE_AFTER_FIXES', 'MERGE_AFTER_FIXES'],
    [['Major'], 'MERGE_AFTER_FIXES', 'SECOND_REVIEW'],
    [['Trivial', 'Critical'], 'MERGE_AFTER_FIXES', 'SECOND_REVIEW'],
    [Array(3).fill('Minor'), 'MERGE_AFTER_FIXES', 'SECOND_REVIEW'],
    [Array(5).fill('Major'), 'MERGE_AFTER_FIXES', 'SECOND_REVIEW'],
    [Array(6).fill('Minor'), 'SECOND_REVIEW', 'SECOND_REVIEW'],
  ]) {
    test(`${reviewableLines} lines, ${JSON.stringify(labels)} follows the policy table`, () => {
      const policy = evaluate(reviewableLines, labels);
      assert.equal(policy.decision, reviewableLines === 1000 ? small : large);
      assert.equal(policy.reviewableLines, reviewableLines);
      assert.equal(policy.firstReview.findings, labels.length);
      assert.equal(policy.firstReview.head, 'head-1');
      assert.equal(policy.secondReviewNeeded, policy.decision === 'SECOND_REVIEW');
      assert.ok(policy.reason.length > 0);
    });
  }
  test(`${reviewableLines} lines without a completed review (including pending/rate-limited bot)`, () => {
    for (const reviews of [[], [review('1', { state: 'PENDING' })], [review('1', { author: { login: 'human' } })]]) {
      const policy = reviewPolicy({ reviewableLines, reviews });
      assert.equal(policy.decision, reviewableLines === 1000 ? 'MERGE_WITHOUT_REVIEW' : 'WAIT_FOR_REVIEW');
      assert.equal(policy.firstReview, null);
      assert.equal(policy.secondReviewNeeded, false);
    }
  });
}

test('unknown, absent and malformed severity labels count as non-minor', () => {
  const bodies = [undefined, '', '_Potential issue_ | _🟣 Unknown_', 'This mentions minor but has no label.', '_Potential issue_ | _Major_\nMinor fix', 42];
  const policy = reviewPolicy({ reviewableLines: 1001, reviews: [review('1')], threads: bodies.map(body => thread('1', '', { body })) });
  assert.deepEqual(policy.firstReview, { head: 'head-1', findings: 6, minor: 0, nonMinor: 6 });
  for (const body of bodies) {
    assert.equal(reviewPolicy({ reviewableLines: 1001, reviews: [review('1')], threads: [thread('1', '', { body })] }).decision, 'SECOND_REVIEW');
  }
});

test('minor labels accept case, emoji and markdown, and explicit severity headers', () => {
  const bodies = ['_Potential issue_ | _🟡 mInOr_', '_Nitpick_ | **🔵 Trivial**', 'Severity: Nitpick'];
  const policy = reviewPolicy({ reviewableLines: 1000, reviews: [review('1')], threads: bodies.map(body => thread('1', '', { body })) });
  assert.deepEqual(policy.firstReview, { head: 'head-1', findings: 3, minor: 3, nonMinor: 0 });
});

test('first completed review is chronological, includes resolved/outdated roots, and excludes replies/other authors', () => {
  const original = thread('1', 'Major');
  original.isResolved = true;
  original.isOutdated = true;
  original.comments.nodes.push({ author, body: '_Issue_ | _Minor_', pullRequestReview: { id: '2' } });
  const reviews = [review('2'), review('1', { author: { login: 'coderabbitai[bot]' } }), review('0', { state: 'PENDING' })];
  const threads = [original, thread('1', 'Minor', { author: { login: 'human' } }), thread('unrelated', 'Major')];
  const before = structuredClone({ reviews, threads });
  const policy = reviewPolicy({ reviewableLines: 1001, reviews, threads });
  assert.deepEqual(policy.firstReview, { head: 'head-1', findings: 1, minor: 0, nonMinor: 1 });
  assert.equal(policy.decision, 'MERGE_AFTER_FIXES');
  assert.deepEqual({ reviews, threads }, before);
});

test('a follow-up with findings requires fixes without requesting a third review', () => {
  const reviews = [review('1'), review('2')];
  const threads = Array.from({ length: 6 }, () => thread('1', 'Minor'));
  assert.equal(reviewPolicy({ reviewableLines: 1000, reviews: reviews.slice(0, 1), threads }).decision, 'SECOND_REVIEW');
  assert.equal(reviewPolicy({ reviewableLines: 1000, reviews: [reviews[0], { ...reviews[1], state: 'PENDING' }], threads }).decision, 'SECOND_REVIEW');
  assert.equal(reviewPolicy({ reviewableLines: 1000, reviews, threads }).decision, 'MERGE_AFTER_FIXES');
  threads.push(thread('2', 'Minor'));
  const policy = reviewPolicy({ reviewableLines: 1000, reviews: [...reviews, review('3')], threads });
  assert.equal(policy.decision, 'MANUAL_REVIEW');
  assert.equal(policy.secondReviewNeeded, false);
  assert.equal(policy.suggestedRequests, 0);
  assert.match(policy.reason, /No third review is required/);
});

test('later findings do not escalate a first review that did not require another review', () => {
  const policy = reviewPolicy({ reviewableLines: 1001, reviews: [review('1'), review('2')], threads: [thread('2', 'Major')] });
  assert.equal(policy.decision, 'MERGE_AFTER_FIXES');
});

test('status observation reuses reviewable size excluding lockfiles and binaries', () => {
  const policy = observeReviewPolicy({
    git: (...args) => {
      assert.deepEqual(args, ['diff', '--numstat', '--no-renames', 'origin/main...head']);
      return '600\t400\tscripts/helper.mjs\n5000\t3000\tpnpm-lock.yaml\n-\t-\timage.png';
    },
    head: 'head',
    pr: { baseRefName: 'main', reviews: { nodes: [], pageInfo: {} }, reviewThreads: { nodes: [], pageInfo: {} } },
  });
  assert.equal(policy.reviewableLines, 1000);
  assert.equal(policy.decision, 'MERGE_WITHOUT_REVIEW');
  assert.match(query, /submittedAt/);
  assert.match(query, /pullRequestReview\{id\}/);
});

test('bounded history warns the coordinator instead of claiming a complete first review', () => {
  for (const [hasPreviousPage, hasNextPage] of [
    [true, false],
    [false, true],
  ]) {
    const policy = observeReviewPolicy({
      git: () => '1\t0\tfile.mjs',
      head: 'head',
      pr: { baseRefName: 'main', reviews: { nodes: [], pageInfo: { hasPreviousPage } }, reviewThreads: { nodes: [], pageInfo: { hasNextPage } } },
    });
    assert.equal(policy.decision, 'MANUAL_REVIEW');
    assert.equal(policy.suggestedRequests, 0);
    assert.equal(policy.firstReview, null);
    assert.match(policy.reason, /inspect manually/);
  }
});

test('status and its JSON summary expose advisory policy without changing readiness', async t => {
  const f = await checkout(t);
  await f.run('publish', '--body-file', f.body, '--skip-review-request');
  f.e.pr.reviews.nodes = [review('1', { commit: { oid: f.e.head } })];
  f.e.pr.reviewThreads.nodes = Array.from({ length: 6 }, () => ({ ...thread('1', 'Minor'), isResolved: true }));
  const record = await f.run('status');
  assert.equal(record.status, 'READY_FOR_HUMAN');
  assert.equal(record.reviewPolicy.decision, 'SECOND_REVIEW');
  assert.equal(record.reviewPolicy.reviewableLines, 1);
  assert.equal(record.reviewPolicy.firstReview.findings, 6);
  assert.deepEqual(workflowSummary(record).reviewPolicy, record.reviewPolicy);
  f.e.pr.reviews.nodes = [];
  f.e.pr.reviewThreads.nodes = [];
  const missing = await f.run('status');
  assert.equal(missing.status, 'READY_FOR_HUMAN');
  assert.equal(missing.reviewPolicy.decision, 'MERGE_WITHOUT_REVIEW');
});

test('current generated headers read the first severity badge only', () => {
  const threads = ['Minor', 'Trivial', 'Major', 'Unknown'].map(label =>
    thread('1', '', {
      body: '<!-- coderabbit-ai-generated:v1 -->\r\n\r\n**<picture><img alt=""></picture> ' + label + '** · **<picture></picture> Minor**\nMinor fix',
    }),
  );
  const policy = reviewPolicy({ reviewableLines: 1100, reviews: [review('1')], threads });
  assert.equal(policy.firstReview.minor, 2);
  assert.equal(policy.firstReview.nonMinor, 2);
  assert.equal(reviewPolicy({ reviewableLines: 1100, reviews: [review('1')], threads: threads.slice(0, 2) }).suggestedRequests, 0);
});

test('surface summary-only architecture feedback without counting duplicate inline findings', () => {
  assert.match(query, /submittedAt body/);
  const body = '## Review comments\n\n#### Architecture Findings\n\nCheck owner identity.';
  const first = review('1', { body });
  const threads = [thread('1', 'Major')];
  const initial = reviewPolicy({ reviewableLines: 1100, reviews: [first], threads });
  assert.deepEqual(initial.architectureReviews, ['1']);
  assert.equal(initial.firstReview.findings, 1);
  assert.equal(initial.suggestedRequests, 1);
  const policy = reviewPolicy({ reviewableLines: 1100, reviews: [first, review('2', { body })], threads });
  assert.deepEqual(policy.architectureReviews, ['1', '2']);
  assert.equal(policy.decision, 'MANUAL_REVIEW');
  assert.match(policy.reason, /follow-up contains architecture feedback/);
  const reply = reviewPolicy({ reviewableLines: 1100, reviews: [first, review('2', { body: '' })], threads });
  assert.equal(reply.reviewRounds, 1);
  assert.equal(reply.decision, 'SECOND_REVIEW');
  assert.equal(policy.suggestedRequests, 0);
});

test('suggest only the next request at each size boundary', () => {
  for (const [lines, before, afterMajor] of [
    [250, 0, 0],
    [251, 1, 0],
    [1000, 1, 0],
    [1001, 1, 1],
  ]) {
    assert.equal(reviewPolicy({ reviewableLines: lines }).suggestedRequests, before);
    assert.equal(evaluate(lines, ['Major']).suggestedRequests, afterMajor);
  }
});
