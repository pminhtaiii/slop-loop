import test from 'node:test';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { deliveryFixture } from './task-local-delivery.fixture.ts';
test('delivery requires a second exact approval and keeps private ancestry out of the integration branch', async t => {
  const f = await deliveryFixture();
  t.after(f.close);
  const head = f.git('rev-parse', 'HEAD');
  const { selection, taskId, branch, verification } = await f.repair();
  assert.equal(verification.status, 'approval');
  const key = { selection, taskId };
  const verified = await f.request('/verify', { ...key, decision: 'approve', binding: verification.binding });
  assert.equal(verified.status, 'committed');
  const proposal = await f.request('/deliver', key);
  assert.equal(proposal.status, 'delivery-approval');
  assert.equal(proposal.branch, branch);
  assert.equal(proposal.parent, head);
  assert.equal(f.git('rev-parse', branch), head);
  const result = await f.request('/deliver', { ...key, decision: 'approve', binding: proposal.binding });
  assert.equal(result.status, 'delivered');
  assert.equal(f.git('rev-parse', branch), proposal.commit);
  assert.equal(f.git('rev-parse', branch + '^'), head);
  assert.equal(f.git('rev-parse', branch + '^{tree}'), f.git('rev-parse', 'refs/studio/' + taskId + '/feature^{tree}'));
  assert.equal(f.git('diff', '--name-only', head, branch), 'main.py');
  assert.equal(f.git('show', branch + ':main.py'), 'fixed');
});
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { recheckFixture } from './task-review-recheck.fixture.ts';

type Local = Awaited<ReturnType<typeof deliveryFixture>>;
async function prepared(f: Local) {
  const { selection, taskId, branch, verification } = await f.repair();
  const key = { selection, taskId };
  const request = (fields: Record<string, unknown> = {}) => f.request('/deliver', { ...key, ...fields });
  assert.equal(verification.status, 'approval');
  const privateCommit = await f.request('/verify', { ...key, decision: 'approve', binding: verification.binding });
  assert.equal(privateCommit.status, 'committed');
  const folder = join(f.directory, 'tasks', taskId);
  return { key, folder, request, branch, privateCommit };
}

test('later developer changes to the same line and unrelated files remain outside the approved task', async t => {
  const f = await deliveryFixture();
  t.after(f.close);
  const resolve = f.repairOwners.resolve;
  f.repairOwners.resolve = id => {
    const owner = resolve(id);
    assert.ok(owner);
    return {
      ...owner,
      verification: {
        ...owner.verification,
        async check(req) {
          if (req.phase === 'candidate') {
            f.save('main.py', 'other developer fix');
            f.save('a.py', 'new staged');
            f.git('add', 'a.py');
            f.save('notes.md', 'other notes');
            f.save('new.py', 'new file');
          }
          return owner.verification.check(req);
        },
      },
    };
  };
  const { request, branch, key, folder, privateCommit } = await prepared(f);
  const before = f.state();
  const offer = await request();
  assert.equal(offer.diverged, true);
  assert.match(String(offer.inherited), /\+captured/);
  assert.match(String(offer.diff), /-captured\n\+fixed/);
  assert.equal((await request({ decision: 'approve', binding: privateCommit.binding })).status, 'held');
  const approve = { decision: 'approve', binding: offer.binding };
  f.policy.permitted = () => false;
  assert.equal((await request(approve)).status, 'held');
  f.policy.permitted = () => true;
  const parked = join(f.base, 'occupied');
  f.git('worktree', 'add', '-q', parked, branch.slice('refs/heads/'.length));
  assert.equal((await request(approve)).status, 'held');
  f.git('worktree', 'remove', parked);
  assert.equal(existsSync(join(folder, 'delivery.intent.json')), false);
  f.policy.checkpoint = phase => {
    if (phase === 'after-ref') throw Error('interrupted');
  };
  assert.equal((await request(approve)).status, 'held');
  assert.equal(f.git('rev-parse', branch), offer.commit);
  assert.equal(existsSync(join(folder, 'delivery.json')), false);
  key.selection = await f.restore();
  const result = await request();
  assert.equal(result.status, 'delivered');
  const receipt = readFileSync(join(folder, 'delivery.json'));
  assert.equal((await request(approve)).status, 'delivered');
  assert.deepEqual(readFileSync(join(folder, 'delivery.json')), receipt);
  assert.equal(f.git('rev-list', '--count', 'HEAD..' + branch), '1');
  assert.equal(f.git('show', branch + ':main.py'), 'fixed');
  assert.equal(f.git('show', branch + ':a.py'), 'initial');
  assert.equal(f.git('ls-tree', branch, 'new.py'), '');
  assert.deepEqual(f.state(), before);
  assert.equal(readFileSync(join(f.root, 'new.py'), 'utf8'), 'new file');
  assert.equal(readFileSync(join(f.root, 'notes.md'), 'utf8'), 'other notes');
  assert.equal(f.git('remote'), '');
  assert.equal(key.taskId, result.taskId);
});

test('rejected delivery, changed branch and a substituted reviewed object never authorize a write', async t => {
  const f = await deliveryFixture();
  t.after(f.close);
  const { key, branch, folder, request } = await prepared(f);
  const offer = await request();
  const approve = { decision: 'approve', binding: offer.binding };
  const feature = 'refs/studio/' + key.taskId + '/feature';
  const verified = f.git('rev-parse', feature);
  f.git('update-ref', feature, 'HEAD');
  assert.equal((await request(approve)).status, 'held');
  f.git('update-ref', feature, verified);
  const intent = join(folder, 'verified.json');
  const original = readFileSync(intent);
  // Construct a real Git tree missing an unrelated tracked file and changing a surviving mode.
  const edited = f
    .git('ls-tree', verified)
    .split('\n')
    .filter(line => !line.endsWith('\ta.py'))
    .map(line => (line.endsWith('\tb.py') ? line.replace('100644', '100755') : line));
  const wrongTree = execFileSync('git', ['mktree'], { cwd: f.root, windowsHide: true, encoding: 'utf8', input: edited.join('\n') + '\n' }).trim();
  assert.notEqual(wrongTree, offer.tree);
  writeFileSync(intent, original.toString().replace(String(offer.tree), wrongTree));
  assert.equal((await request(approve)).status, 'held');
  assert.equal(f.git('rev-parse', branch), offer.parent);
  assert.equal(existsSync(join(folder, 'delivery.json')), false);
  writeFileSync(intent, original);
  f.git('update-ref', branch, verified);
  assert.equal((await request(approve)).status, 'held');
  assert.equal(f.git('rev-parse', branch), verified);
  f.git('update-ref', branch, 'HEAD');
  assert.equal((await request({ ...approve, decision: 'reject' })).status, 'rejected');
  assert.equal((await request(approve)).status, 'rejected');
  assert.equal(f.git('rev-parse', branch), offer.parent);
  assert.equal(existsSync(join(folder, 'delivery.json')), false);
});

for (const point of ['before-ref', 'before-ack']) {
  test('restart after ' + point + ' never replays a branch update', async t => {
    const f = await deliveryFixture();
    t.after(f.close);
    const { request, key, folder, branch } = await prepared(f);
    const offer = await request();
    const approve = { decision: 'approve', binding: offer.binding };
    let count = 0;
    f.policy.checkpoint = phase => {
      if (phase === point) {
        count++;
        throw Error('interrupted');
      }
    };
    assert.equal((await request(approve)).status, 'held');
    key.selection = await f.restore();
    const response = await request(approve);
    const advanced = point === 'before-ack';
    assert.equal(response.status, advanced ? 'delivered' : 'held');
    assert.equal(count, 1);
    assert.equal(f.git('rev-parse', branch), advanced ? offer.commit : offer.parent);
    assert.equal(existsSync(join(folder, 'delivery.json')), advanced);
  });
}

test('failed checks withhold delivery before either reviewer sees a proposal', async t => {
  const f = await deliveryFixture('failed');
  t.after(f.close);
  const { selection, taskId, branch, verification } = await f.repair();
  assert.equal(verification.status, 'held');
  assert.equal((await f.request('/deliver', { selection, taskId })).status, 'held');
  assert.equal(f.reviews.length, 0);
  assert.equal(f.git('rev-parse', branch), f.git('rev-parse', 'HEAD'));
});

test('review blockers require a new verified correction and both reviewers before the local offer', async t => {
  const owner = await recheckFixture();
  const f = await deliveryFixture('clean', owner);
  t.after(f.close);
  const { selection, taskId, verification } = await f.repair();
  const key = { selection, taskId };
  assert.equal(verification.status, 'changes');
  assert.equal((await f.request('/deliver', key)).status, 'held');
  const corrected = await f.request('/verify', { ...key, decision: 'repair', binding: verification.binding });
  assert.equal(corrected.status, 'corrected');
  const renewed = await f.request('/verify', { ...key, decision: 'recheck', binding: corrected.binding });
  assert.equal(renewed.status, 'approval');
  assert.deepEqual(owner.corrections, ['corrected\n']);
  assert.deepEqual(owner.turns.map(v => v.role).sort(), ['spec', 'standards']);
  assert.equal((await f.request('/verify', { ...key, decision: 'approve', binding: renewed.binding })).status, 'committed');
  const offer = await f.request('/deliver', key);
  assert.equal(offer.status, 'delivery-approval');
  assert.match(String(offer.diff), /-captured\n\+corrected/);
  assert.equal(offer.corrections, 1);
});
