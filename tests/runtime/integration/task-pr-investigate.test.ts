import assert from 'node:assert/strict';
import test from 'node:test';
import { investigationFixture, failures } from './task-pr-investigate.fixture.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';

test('a running review holds one proposal and a green review refreshes the three comments', async t => {
  const f = await investigationFixture();
  t.after(f.close);
  const read = await f.publish();
  const pending = await read();
  assert.equal(pending.status, 'pending');
  assert.ok(Array.isArray(pending.findings));
  assert.equal(pending.findings.length, 3);
  assert.equal(pending.proposal, undefined);
  f.state.pending = false;
  await f.advance();
  const green = await read();
  assert.equal(green.status, 'checks-passed');
  assert.ok(Array.isArray(green.findings));
  assert.equal(green.findings.length, 3);
  assert.equal(f.state.pages.filter(s => s === 'reviewThreads:next').length, 2);
  assert.equal(f.state.writes, 2);
  assert.ok(isObj(green.proposal) && Array.isArray(green.proposal.groups));
  assert.equal(green.proposal.groups.length, 2);
  assert.equal(green.proposal.groups[0].sources.length, 2);
  const calls = f.state.calls;
  await f.advance();
  assert.deepEqual((await read()).proposal, green.proposal);
  assert.equal(f.state.calls, calls);
  const original = f.state.sha;
  f.state.extra = true;
  f.state.checks = failures(original);
  await f.advance();
  const report = await read();
  assert.ok(Array.isArray(report.findings) && Array.isArray(report.diagnosis));
  assert.equal(report.findings[0].author, 'senior');
  assert.equal(report.findings.filter(r => r.category === 'disputed').length, 2);
  assert.deepEqual(
    report.diagnosis.map(r => r.category),
    ['regression', 'baseline', 'infrastructure', 'flaky', 'unknown', 'policy'],
  );
  assert.deepEqual(
    report.diagnosis.filter(r => r.rerun).map(r => r.name),
    ['runner', 'timing'],
  );
  assert.doesNotMatch(JSON.stringify(report), /Rerun all jobs|unsafe/);
  const command = { binding: report.findings[0].binding, resolution: 'decline' };
  const accepted = await read(command);
  assert.ok(Array.isArray(accepted.findings));
  assert.equal(accepted.findings[0].disposition, 'decline');
  f.state.comments[0] = 'Correct revised behavior';
  await f.advance();
  const changed = await read(command);
  assert.ok(Array.isArray(changed.findings));
  assert.equal(changed.findings[0].disposition, undefined);
  f.state.unavailable = true;
  await f.advance();
  assert.equal((await read()).status, 'held');
  f.state.unavailable = false;
  f.state.noDiagnosis = true;
  await f.advance();
  assert.equal((await read()).proposal, undefined);
  assert.equal(f.state.writes, 2);
  assert.equal(f.bare('rev-parse', 'refs/heads/repair/watch'), original);
});

test('monitor-only expiry retains one report and superseded evidence cannot dispatch effects', async t => {
  const f = await investigationFixture(true);
  t.after(f.close);
  const read = await f.publish();
  assert.equal((await read()).status, 'pending');
  const before = f.charged();
  const head = f.state.sha;
  f.state.barrier = async () => {
    f.state.sha = 'a'.repeat(40);
  };
  await f.advance();
  const stale = await read();
  assert.ok(['superseded', 'held'].includes(String(stale.status)));
  assert.equal(stale.proposal, undefined);
  f.state.sha = head;
  f.state.barrier = undefined;
  f.state.extra = true;
  await f.advance();
  const pending = await read();
  assert.ok(Array.isArray(pending.findings) && pending.findings.every(r => !r.binding));
  assert.equal(pending.proposal, undefined);
  await f.advance(120000);
  const expired = await read();
  assert.equal(expired.status, 'expired');
  assert.ok(isObj(expired.proposal) && expired.proposal.reportOnly === true);
  assert.deepEqual((await read()).proposal, expired.proposal);
  assert.equal(f.state.writes, 2);
  assert.equal(f.charged(), before);
  assert.equal(f.bare('rev-parse', 'refs/heads/repair/watch'), head);
});
