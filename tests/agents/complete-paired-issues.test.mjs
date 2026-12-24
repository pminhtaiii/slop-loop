import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import test from 'node:test';
import { join } from 'node:path';
import { runIssueCompletion } from '../../scripts/agents/complete-paired-issues.mjs';
import { ACTIVE_POLICY_ID, POLICIES, evaluateRequired, parseHistoricalBindings } from '../../scripts/ci/required-checks.mjs';
import { completionMarkerFor, fixture, markerFor, mergePr, publicHead, publicRepository, requiredChecks } from './support/complete-paired-issues-fixture.mjs';

const historicalBinding = { repositoryId: 101, headRepositoryId: 101, number: 7, head: publicHead, tree: 'c'.repeat(40), policy: 'ci-v1' };

function useHistoricalChecks(f) {
  f.checks.splice(
    0,
    f.checks.length,
    ...POLICIES['ci-v1'].required.map((name, id) => ({ id: id + 1, name, head_sha: publicHead, status: 'completed', conclusion: 'success', app: { slug: 'github-actions' } })),
  );
}

test('an audited historical merged PR uses its bound policy and preserves preview/apply safeguards', async t => {
  const f = await fixture(t, { historicalBindings: [historicalBinding], loseCloseResponse: false });
  mergePr(f);
  useHistoricalChecks(f);
  assert.equal((await runIssueCompletion(f.args, { execute: f.execute })).status, 'READY_TO_COMPLETE');
  assert.deepEqual(f.writes, []);
  assert.equal((await runIssueCompletion([...f.args, '--apply'], { execute: f.execute })).status, 'COMPLETED');
  assert.equal(f.publicIssue.state, 'closed');
});

test('retained paired receipts resume an audited development merge without resending a public comment', async t => {
  const f = await fixture(t, { historicalBindings: [historicalBinding], loseCloseResponse: false, loseCommentResponse: publicRepository });
  mergePr(f);
  f.prs.primary.baseRefName = 'development';
  useHistoricalChecks(f);
  await assert.rejects(runIssueCompletion([...f.args, '--apply'], { execute: f.execute }), /lost comment response/);
  const path = join(f.root, '.agent-work', 'paired-issue-completion', 'localized-bug.json');
  const legacy = JSON.parse(await readFile(path, 'utf8'));
  legacy.targets.submission = 'retired/other';
  legacy.issues.submission = { number: 12, url: 'https://github.com/retired/other/issues/12' };
  legacy.resolvingPr.submission = { ...legacy.resolvingPr.primary, repository: 'retired/other', url: 'https://github.com/retired/other/pull/7' };
  legacy.progress.submission = { closed: true };
  legacy.verified.submissionHead = 'b'.repeat(40);
  legacy.verified.submissionTree = legacy.verified.publicTree;
  legacy.verified.submissionMergedAt = legacy.verified.publicMergedAt;
  legacy.verified.issueBodies.submission = 'd'.repeat(64);
  await writeFile(path, JSON.stringify(legacy));
  f.publicIssue.body += '\nChanged acceptance.';
  await assert.rejects(runIssueCompletion([...f.args, '--apply'], { execute: f.execute }), /changed after preview/);
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), legacy);
  f.publicIssue.body = f.publicIssue.body.split('\nChanged acceptance.')[0];
  const result = await runIssueCompletion([...f.args, '--apply'], { execute: f.execute });
  assert.equal(result.status, 'COMPLETED');
  assert.deepEqual(
    f.writes.map(write => write.kind),
    ['comment', 'close'],
  );
  assert.ok(f.writes.every(write => write.repository === publicRepository));
  const current = JSON.parse(await readFile(path, 'utf8'));
  assert.deepEqual(current.legacyPairedRecord, legacy);
  assert.equal(current.progress.primary.closed, true);
  assert.ok(!JSON.stringify(result).includes('retired/other'));
});

test('development requires a merged PR and an exact audit binding even with passing active checks', async t => {
  const f = await fixture(t, { historicalBindings: [historicalBinding] });
  f.prs.primary.baseRefName = 'development';
  await assert.rejects(runIssueCompletion([...f.args, '--apply'], { execute: f.execute }), /main base/);
  mergePr(f);
  await writeFile(join(f.root, 'config', 'legacy-ci-heads.json'), JSON.stringify({ schemaVersion: 1, entries: [{ ...historicalBinding, tree: 'b'.repeat(40) }] }));
  await assert.rejects(runIssueCompletion([...f.args, '--apply'], { execute: f.execute }), /audited historical binding/);
  assert.deepEqual(f.writes, []);
});

test('historical completion refuses every substituted binding field before remote writes', async t => {
  for (const [field, value] of Object.entries({ repositoryId: 102, headRepositoryId: 102, number: 8, head: 'd'.repeat(40), tree: 'd'.repeat(40) })) {
    await t.test(field, async t => {
      const f = await fixture(t, { historicalBindings: [{ ...historicalBinding, [field]: value }] });
      mergePr(f);
      useHistoricalChecks(f);
      assert.equal((await runIssueCompletion([...f.args, '--apply'], { execute: f.execute })).status, 'WAITING_CI');
      assert.deepEqual(f.writes, []);
      assert.equal(f.publicIssue.state, 'open');
    });
  }
});

test('historical completion requires live merged identity and never falls back between check policies', async t => {
  for (const state of ['OPEN', 'CLOSED']) {
    const f = await fixture(t, { historicalBindings: [historicalBinding] });
    mergePr(f);
    f.prs.primary.state = state;
    useHistoricalChecks(f);
    const result = await runIssueCompletion([...f.args, '--apply'], { execute: f.execute });
    assert.equal(result.status, state === 'OPEN' ? 'WAITING_PR' : 'BLOCKED');
    assert.deepEqual(f.writes, []);
  }
  const changed = await fixture(t, { historicalBindings: [historicalBinding], publicPull: { merged_at: null } });
  mergePr(changed);
  useHistoricalChecks(changed);
  await assert.rejects(runIssueCompletion([...changed.args, '--apply'], { execute: changed.execute }), /binding identity changed or is not merged/);
  assert.deepEqual(changed.writes, []);

  const currentOnly = await fixture(t, { historicalBindings: [historicalBinding] });
  mergePr(currentOnly);
  assert.equal((await runIssueCompletion([...currentOnly.args, '--apply'], { execute: currentOnly.execute })).status, 'WAITING_CI');
  assert.deepEqual(currentOnly.writes, []);
});

test('historical completion still refuses stale, foreign-app and latest failed checks without effects', async t => {
  for (const kind of ['stale', 'foreign', 'failed-rerun']) {
    const f = await fixture(t, { historicalBindings: [historicalBinding] });
    mergePr(f);
    useHistoricalChecks(f);
    if (kind === 'stale') for (const check of f.checks) check.head_sha = 'd'.repeat(40);
    if (kind === 'foreign') for (const check of f.checks) check.app.slug = 'other-app';
    if (kind === 'failed-rerun') f.checks.push({ ...f.checks[0], id: 100, conclusion: 'failure' });
    assert.equal((await runIssueCompletion([...f.args, '--apply'], { execute: f.execute })).status, kind === 'failed-rerun' ? 'BLOCKED' : 'WAITING_CI');
    assert.deepEqual(f.writes, []);
    assert.equal(f.publicIssue.state, 'open');
  }
});

test('an open resolving PR returns WAITING_PR without remote writes', async t => {
  const f = await fixture(t);
  const open = await runIssueCompletion(f.args, { execute: f.execute });
  assert.equal(open.status, 'WAITING_PR');
  assert.deepEqual(f.writes, []);
});

test('a merged PR previews READY_TO_COMPLETE without remote writes', async t => {
  const f = await fixture(t);
  mergePr(f);
  const preview = await runIssueCompletion(f.args, { execute: f.execute });
  assert.equal(preview.status, 'READY_TO_COMPLETE');
  assert.deepEqual(f.writes, []);
});

test('apply closes the public issue and recovers a lost close response without duplicate comments', async t => {
  const f = await fixture(t);
  mergePr(f);
  await assert.rejects(runIssueCompletion([...f.args, '--apply'], { execute: f.execute }), /lost close response/);
  const recovered = await runIssueCompletion([...f.args, '--apply'], { execute: f.execute });
  assert.equal(recovered.status, 'COMPLETED');
  assert.deepEqual(f.repositories[publicRepository].issues[0].state, 'closed');
  assert.equal(f.writes.filter(write => write.kind === 'comment').length, 1);
  assert.equal(f.writes.filter(write => write.kind === 'close').length, 1);
  assert.match(f.writes.find(write => write.kind === 'comment' && write.repository === publicRepository).body, new RegExp(f.prs.primary.url.replaceAll('/', '\\/')));
  assert.doesNotMatch(f.writes.find(write => write.kind === 'comment' && write.repository === publicRepository).body, /course\/private|github\.com\/course\/private/i);
});

test('lost comment responses recover from the shared marker without duplicating audit comments', async t => {
  const f = await fixture(t, { loseCommentResponse: publicRepository, loseCloseResponse: false });
  mergePr(f);
  await assert.rejects(runIssueCompletion([...f.args, '--apply'], { execute: f.execute }), /lost comment response/);
  assert.equal(f.publicIssue.comments.length, 1);

  const recovered = await runIssueCompletion([...f.args, '--apply'], { execute: f.execute });

  assert.equal(recovered.status, 'COMPLETED');
  assert.equal(f.writes.filter(write => write.kind === 'comment' && write.repository === publicRepository).length, 1);
  assert.equal(f.writes.filter(write => write.kind === 'close').length, 1);
});

test('already closed issues stay untouched', async t => {
  const f = await fixture(t, { loseCloseResponse: false });
  mergePr(f);
  f.publicIssue.state = 'closed';

  const result = await runIssueCompletion([...f.args, '--apply'], { execute: f.execute });

  assert.equal(result.status, 'COMPLETED');
  assert.equal(f.publicIssue.comments.length, 0);
  assert.equal(
    f.writes.some(write => write.repository === publicRepository),
    false,
  );
});

test('waiting previews accept revised evidence until an apply starts', async t => {
  const f = await fixture(t);
  const waiting = await runIssueCompletion(f.args, { execute: f.execute });
  assert.equal(waiting.status, 'WAITING_PR');
  await writeFile(
    f.evidenceFile,
    JSON.stringify({
      schemaVersion: 1,
      summary: 'Updated after review feedback.',
      acceptance: [{ criterion: 'The localized display is correct.', evidence: 'The revised focused check passed.' }],
    }),
  );
  const stillWaiting = await runIssueCompletion(f.args, { execute: f.execute });
  assert.equal(stillWaiting.status, 'WAITING_PR');

  mergePr(f);
  const firstPreview = await runIssueCompletion(f.args, { execute: f.execute });
  assert.equal(firstPreview.status, 'READY_TO_COMPLETE');
  await writeFile(
    f.evidenceFile,
    JSON.stringify({
      schemaVersion: 1,
      summary: 'Final verified repair.',
      acceptance: [{ criterion: 'The localized display is correct.', evidence: 'Final verification passed.' }],
    }),
  );
  const revisedPreview = await runIssueCompletion(f.args, { execute: f.execute });
  assert.equal(revisedPreview.status, 'READY_TO_COMPLETE');
  assert.deepEqual(f.writes, []);
});

test('feature heads may advance while PRs are open, then the merged current heads are checked', async t => {
  const f = await fixture(t);
  assert.equal((await runIssueCompletion(f.args, { execute: f.execute })).status, 'WAITING_PR');
  f.prs.primary.headRefOid = 'd'.repeat(40);
  for (const check of f.checks) check.head_sha = f.prs.primary.headRefOid;
  mergePr(f);

  const result = await runIssueCompletion(f.args, { execute: f.execute });

  assert.equal(result.status, 'READY_TO_COMPLETE');
  assert.deepEqual(f.writes, []);
});

test('completion rejects a changed merged head after a ready preview', async t => {
  const f = await fixture(t);
  mergePr(f);
  assert.equal((await runIssueCompletion(f.args, { execute: f.execute })).status, 'READY_TO_COMPLETE');
  f.prs.primary.headRefOid = 'd'.repeat(40);
  for (const check of f.checks) check.head_sha = f.prs.primary.headRefOid;

  await assert.rejects(runIssueCompletion([...f.args, '--apply'], { execute: f.execute }), /head.*changed after preview/i);
  assert.deepEqual(f.writes, []);
});

test('completion revalidates issue criteria before posting comments', async t => {
  const f = await fixture(t, { changeIssueBodyAtCheck: 1 });
  mergePr(f);

  await assert.rejects(runIssueCompletion([...f.args, '--apply'], { execute: f.execute }), /issue evidence changed before completion comments/i);
  assert.equal(f.publicIssue.state, 'open');
  assert.deepEqual(f.writes, []);
});

test('completion revalidates the closed issue and leaves partial completion recorded on drift', async t => {
  const f = await fixture(t, { changeIssueAfterClose: true, loseCloseResponse: false });
  mergePr(f);

  await assert.rejects(runIssueCompletion([...f.args, '--apply'], { execute: f.execute }), /did not close/i);

  assert.equal(f.publicIssue.state, 'closed');
  assert.equal(f.writes.filter(write => write.kind === 'close' && write.repository === publicRepository).length, 1);
});

test('failing, spoofed, or incomplete exact-head checks and invalid source tree deny apply', async t => {
  const failed = await fixture(t);
  mergePr(failed);
  failed.checks[0].conclusion = 'failure';
  const failure = await runIssueCompletion([...failed.args, '--apply'], { execute: failed.execute });
  assert.equal(failure.status, 'BLOCKED');
  assert.deepEqual(failed.writes, []);

  const skipped = await fixture(t);
  mergePr(skipped);
  skipped.checks[0].conclusion = 'skipped';
  const skip = await runIssueCompletion([...skipped.args, '--apply'], { execute: skipped.execute });
  assert.equal(skip.status, 'BLOCKED');
  assert.deepEqual(skipped.writes, []);

  const spoofed = await fixture(t);
  mergePr(spoofed);
  for (const check of spoofed.checks) check.app.slug = 'other-app';
  const spoof = await runIssueCompletion([...spoofed.args, '--apply'], { execute: spoofed.execute });
  assert.equal(spoof.status, 'WAITING_CI');
  assert.deepEqual(spoofed.writes, []);

  const stale = await fixture(t);
  mergePr(stale);
  for (const check of stale.checks) check.head_sha = 'f'.repeat(40);
  const staleReport = await runIssueCompletion([...stale.args, '--apply'], { execute: stale.execute });
  assert.equal(staleReport.status, 'WAITING_CI');
  assert.deepEqual(stale.writes, []);

  const mismatch = await fixture(t, { invalidTree: true });
  mergePr(mismatch);
  await assert.rejects(runIssueCompletion([...mismatch.args, '--apply'], { execute: mismatch.execute }), /invalid commit tree/);
  assert.deepEqual(mismatch.writes, []);
});

test('merged completion uses only the active policy and never a ci-v1 or unbound historical name set', async t => {
  parseHistoricalBindings(await readFile(new URL('../../config/legacy-ci-heads.json', import.meta.url), 'utf8'));
  assert.equal(ACTIVE_POLICY_ID, 'ci-v5', 'Narrowed gating makes the four ci-v5 names current');
  assert.deepEqual([...requiredChecks], [...POLICIES['ci-v5'].required]);

  const v1 = await fixture(t);
  mergePr(v1);
  v1.checks.splice(
    0,
    v1.checks.length,
    ...POLICIES['ci-v1'].required.map((name, id) => ({ id: id + 1, name, head_sha: publicHead, status: 'completed', conclusion: 'success', app: { slug: 'github-actions' } })),
  );
  const wrongPolicy = await runIssueCompletion([...v1.args, '--apply'], { execute: v1.execute });
  assert.equal(wrongPolicy.status, 'WAITING_CI', 'ci-v1 names do not satisfy the active ci-v5 policy');
  assert.deepEqual(v1.writes, []);

  const head = publicHead;
  const oldRuns = POLICIES['ci-v1'].required.map((name, id) => ({ id: id + 1, name, head_sha: head, status: 'completed', conclusion: 'success', app: { slug: 'github-actions' } }));
  const newRuns = requiredChecks.map((name, id) => ({ id: id + 1, name, head_sha: head, status: 'completed', conclusion: 'success', app: { slug: 'github-actions' } }));
  assert.equal(evaluateRequired({ policy: POLICIES['ci-v5'], head, checks: oldRuns }).status, 'WAITING');
  assert.equal(evaluateRequired({ policy: POLICIES['ci-v1'], head, checks: newRuns }).status, 'WAITING');
  assert.equal(evaluateRequired({ policy: POLICIES['ci-v5'], head, checks: newRuns }).status, 'READY');
});

test('cross-repository PRs and changed PR identity are refused', async t => {
  const cross = await fixture(t);
  mergePr(cross);
  cross.prs.primary.isCrossRepository = true;
  await assert.rejects(runIssueCompletion([...cross.args, '--apply'], { execute: cross.execute }), /cross-repository/i);
  assert.deepEqual(cross.writes, []);

  const replacement = await fixture(t);
  mergePr(replacement);
  assert.equal((await runIssueCompletion(replacement.args, { execute: replacement.execute })).status, 'READY_TO_COMPLETE');
  replacement.prs.primary.headRefName = 'feat/tooling-other';
  await assert.rejects(runIssueCompletion([...replacement.args, '--apply'], { execute: replacement.execute }), /resolving PR changed/i);
  assert.deepEqual(replacement.writes, []);
});

test('development targets and conflicting retained issue receipts fail before writes', async t => {
  const target = await fixture(t);
  mergePr(target);
  target.prs.primary.baseRefName = 'development';
  await assert.rejects(runIssueCompletion([...target.args, '--apply'], { execute: target.execute }), /main base/);
  assert.deepEqual(target.writes, []);

  const receipt = await fixture(t);
  const issueRecordDir = join(receipt.root, '.agent-work', 'paired-issues');
  await mkdir(issueRecordDir, { recursive: true });
  await writeFile(
    join(issueRecordDir, 'localized-bug.json'),
    JSON.stringify({
      schemaVersion: 1,
      key: 'localized-bug',
      marker: markerFor('localized-bug'),
      targets: { primary: publicRepository },
      receipts: { primary: { number: 99, url: `https://github.com/${publicRepository}/issues/99` } },
    }),
  );
  await assert.rejects(runIssueCompletion(receipt.args, { execute: receipt.execute }), /receipt no longer matches/i);
  assert.deepEqual(receipt.writes, []);
});

test('duplicate ticket markers and conflicting marker comments are refused', async t => {
  const duplicateIssue = await fixture(t);
  duplicateIssue.repositories[publicRepository].issues.push({
    ...duplicateIssue.publicIssue,
    number: 99,
    html_url: `https://github.com/${publicRepository}/issues/99`,
    comments: [],
  });
  await assert.rejects(runIssueCompletion(duplicateIssue.args, { execute: duplicateIssue.execute }), /multiple issues/i);
  assert.deepEqual(duplicateIssue.writes, []);

  const markedPr = await fixture(t);
  markedPr.publicIssue.pull_request = { url: `https://github.com/${publicRepository}/pull/11` };
  await assert.rejects(runIssueCompletion(markedPr.args, { execute: markedPr.execute }), /pull request/i);
  assert.deepEqual(markedPr.writes, []);

  const conflict = await fixture(t);
  mergePr(conflict);
  conflict.publicIssue.comments.push(`Conflicting audit entry.\n${completionMarkerFor('localized-bug')}`);
  await assert.rejects(runIssueCompletion(conflict.args, { execute: conflict.execute }), /conflicting evidence/i);
  assert.deepEqual(conflict.writes, []);
});

test('malformed or oversized evidence is refused while large local evidence yields bounded comments', async t => {
  const malformed = await fixture(t);
  await writeFile(malformed.evidenceFile, '{"schemaVersion":1,"summary":"ok","acceptance":[]}');
  await assert.rejects(runIssueCompletion(malformed.args, { execute: malformed.execute }), /at least one acceptance entry/i);
  assert.deepEqual(malformed.writes, []);

  const tooLarge = await fixture(t, { loseCloseResponse: false });
  mergePr(tooLarge);
  const evidence = {
    schemaVersion: 1,
    summary: 'x'.repeat(65_390),
    acceptance: [{ criterion: 'criterion', evidence: 'evidence' }],
  };
  const content = JSON.stringify(evidence);
  assert.ok(Buffer.byteLength(content) <= 65_536);
  await writeFile(tooLarge.evidenceFile, content);
  assert.equal((await runIssueCompletion([...tooLarge.args, '--apply'], { execute: tooLarge.execute })).status, 'COMPLETED');
  for (const write of tooLarge.writes.filter(write => write.kind === 'comment')) {
    assert.ok(Buffer.byteLength(write.body) < 1000);
    assert.equal(write.body.includes(evidence.summary), false);
  }
  const oversized = await fixture(t);
  await writeFile(oversized.evidenceFile, 'x'.repeat(65_537));
  await assert.rejects(runIssueCompletion(oversized.args, { execute: oversized.execute }), /Evidence file exceeds 65536 bytes/);
  assert.deepEqual(oversized.writes, []);
});

test('audit comments contain metadata instead of protected free-form evidence', async t => {
  const f = await fixture(t, { loseCloseResponse: false });
  mergePr(f);
  const evidence = {
    schemaVersion: 1,
    summary: 'SYNTHETIC_PRIVATE_KEY_BYTES and raw source context',
    acceptance: [{ criterion: 'CONFIDENTIAL_CRITERION_TEXT', evidence: 'SYNTHETIC_PROMPT_AND_TOKEN_PAYLOAD' }],
  };
  await writeFile(f.evidenceFile, JSON.stringify(evidence));
  assert.equal((await runIssueCompletion([...f.args, '--apply'], { execute: f.execute })).status, 'COMPLETED');
  const digest = createHash('sha256').update(JSON.stringify(evidence)).digest('hex');
  const comments = f.writes.filter(write => write.kind === 'comment');
  assert.equal(comments.length, 1);
  for (const comment of comments) {
    assert.doesNotMatch(comment.body, /SYNTHETIC_|CONFIDENTIAL_|raw source context/);
    assert.ok(comment.body.includes(digest));
    assert.match(comment.body, /Acceptance criteria attested: 1/);
  }
});

test('each audit comment revalidates admission after the first comment changes counterpart criteria', async t => {
  const f = await fixture(t, { changeIssueAfterComment: true, loseCloseResponse: false });
  mergePr(f);
  await assert.rejects(runIssueCompletion([...f.args, '--apply'], { execute: f.execute }), /changed/i);
  assert.equal(f.writes.filter(write => write.kind === 'comment').length, 1);
  assert.equal(f.writes.filter(write => write.kind === 'close').length, 0);
  assert.equal(f.publicIssue.state, 'open');
});
