import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { resumeFixture, type ResumeOptions, change, source } from './parallel-resume.fixture.ts';

test('reopen after the first checkpoint, then explicitly resume only the missing assignment', async t => {
  const options: ResumeOptions = { pause: 'checkpointed', correction: true };
  const f = await resumeFixture(options);
  t.after(f.close);
  const before = f.state();
  const plan = await f.start();
  assert.equal(plan.status, 'plan-approval');
  const result = await f.approve();
  assert.equal(result.status, 'held', JSON.stringify(result));
  assert.deepEqual(f.events, ['investigator', 'a']);
  const ref = 'refs/studio/' + String(plan.taskId) + '/checkpoint';
  assert.equal(f.git('show', ref + ':main.py'), change('a', source).trim());
  delete options.pause;
  await f.restart();
  const recovered = await f.recover();
  assert.equal(recovered.status, 'recovered', JSON.stringify(recovered));
  assert.deepEqual(f.events, ['investigator', 'a']);
  const budget = readFileSync(join(f.folder(), 'schedule.json'), 'utf8');
  options.denied = true;
  assert.equal((await f.resume(recovered.revision)).status, 'held');
  delete options.denied;
  const assignment = f.git('for-each-ref', '--format=%(refname)', 'refs/studio/' + String(plan.taskId) + '/assignment-*').trim();
  const commit = f.git('rev-parse', assignment);
  f.git('update-ref', assignment, 'HEAD');
  assert.equal((await f.recover()).status, 'held');
  f.git('update-ref', assignment, commit);
  const lease = join(f.folder(), 'a-' + assignment.split('assignment-')[1]?.slice(0, 10) + '.registered.json');
  const registered = readFileSync(lease);
  writeFileSync(lease, '{}');
  assert.equal((await f.recover()).status, 'held');
  writeFileSync(lease, registered);
  const evidence = lease.replace('.registered.json', '.observed-1.json');
  const observed = readFileSync(evidence);
  writeFileSync(evidence, '{}');
  assert.equal((await f.recover()).status, 'held');
  writeFileSync(evidence, observed);
  options.pause = 'integrated';
  assert.equal((await f.resume(recovered.revision)).status, 'held');
  delete options.pause;
  await f.restart();
  const all = await f.recover();
  assert.equal(all.status, 'recovered', JSON.stringify(all));
  assert.deepEqual(f.events, ['investigator', 'a', 'c']);
  const saved = await f.resume(all.revision);
  assert.equal(saved.status, 'saved', JSON.stringify({ saved, events: f.events }));
  assert.deepEqual(f.events, ['investigator', 'a', 'c', 'standards', 'spec']);
  assert.equal(readFileSync(join(f.folder(), 'schedule.json'), 'utf8'), budget);
  assert.equal(f.git('rev-list', '--count', ref), '3');
  assert.equal(f.git('show', ref + ':main.py'), change('c', change('a', source)).trim());
  const combined = change('c', change('a', source));
  assert.deepEqual(f.checks, [source, change('a', source), combined, combined]);
  const review = saved.verification;
  assert.ok(isObj(review));
  assert.equal(review.status, 'changes');
  for (const prompt of f.prompts) {
    const diff = JSON.parse(prompt).files.find((file: { path: string }) => file.path === 'review/diff.patch').text;
    assert.match(diff, /\+def valid\(day\): return day <= 30/);
    assert.match(diff, /\+def first\(\): return True/);
  }
  assert.equal((await f.verify({ decision: 'repair', binding: 'b'.repeat(64) })).status, 'held');
  const corrected = await f.verify({ decision: 'repair', binding: review.binding });
  assert.equal(corrected.status, 'corrected', JSON.stringify(corrected));
  const done = await f.verify({ decision: 'recheck', binding: corrected.binding });
  assert.equal(done.status, 'approval', JSON.stringify(done));
  assert.equal(f.checks.at(-1), combined.replace('<= 30', '< 31'));
  assert.deepEqual(f.events, ['investigator', 'a', 'c', 'standards', 'spec', 'correction', 'standards', 'spec']);
  for (const prompt of f.prompts.slice(2)) {
    const { role, session } = JSON.parse(prompt);
    assert.match(session.fullDiff, /\+def first\(\): return True/);
    assert.match(session.fullDiff, /\+def valid\(day\): return day < 31/);
    assert.match(prompt, role === 'spec' ? /Lost behavior/ : /Lost API/);
    assert.doesNotMatch(prompt, role === 'spec' ? /Lost API/ : /Lost behavior/);
  }
  await f.restart();
  const reopened = await f.verify();
  assert.equal(reopened.binding, done.binding);
  assert.deepEqual(reopened.assessment, done.assessment);
  assert.equal(reopened.status, 'approval');
  assert.equal(f.events.length, 8);
  assert.deepEqual(f.state(), before);
});

for (const mode of ['reserved', 'lost', 'stopped'] as const) {
  test('hold a ' + mode + ' provider operation without replaying the approval or applying late changes', async t => {
    const options: ResumeOptions = { pause: mode, unknown: mode === 'lost' };
    const f = await resumeFixture(options);
    t.after(f.close);
    const before = f.state();
    const plan = await f.start();
    if (mode === 'lost') options.pause = 'scheduled';
    assert.equal((await f.approve()).status, 'held');
    if (mode === 'lost') {
      assert.deepEqual(f.events, ['investigator']);
      const pending = await f.recover();
      assert.equal(pending.status, 'recovered');
      options.pause = mode;
      assert.equal((await f.resume(pending.revision)).status, 'held');
    }
    const events = mode === 'reserved' ? ['investigator'] : ['investigator', 'a'];
    assert.deepEqual(f.events, events);
    const ledger = f.calls();
    assert.deepEqual(
      ledger.map(row => row.status),
      ['observed', mode === 'reserved' ? 'reserved' : mode === 'lost' ? 'uncertain' : 'observed'],
    );
    if (mode === 'stopped') assert.deepEqual(f.stops, ['denied', 'stopped', 'denied']);
    delete options.pause;
    assert.equal((await f.approve()).status, 'held');
    await f.restart();
    assert.equal((await f.recover()).status, 'held');
    assert.equal((await f.resume('a'.repeat(64))).status, 'held');
    assert.deepEqual(f.events, events);
    assert.deepEqual(f.calls(), ledger);
    assert.equal(f.git('show', 'refs/studio/' + String(plan.taskId) + '/checkpoint:main.py'), source.trim());
    assert.deepEqual(f.state(), before);
  });
}
test('refuse a reviewer write and stop before the second verdict', async t => {
  const f = await resumeFixture({ write: true });
  t.after(f.close);
  const before = f.state();
  await f.start();
  assert.equal((await f.approve()).status, 'held');
  assert.deepEqual(f.events, ['investigator', 'a', 'c', 'standards']);
  await f.restart();
  assert.equal((await f.verify()).status, 'held');
  assert.deepEqual(f.state(), before);
});
