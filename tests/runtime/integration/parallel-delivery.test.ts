import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import { token } from './project-library.fixture.ts';
import { instruction } from './investigator.fixture.ts';
import { parallelDelivery, first, combined, corrected } from './parallel-delivery.fixture.ts';

type Fixture = Awaited<ReturnType<typeof parallelDelivery>>;
async function prepare(f: Fixture) {
  async function request(path: string, data: unknown) {
    const response = await fetch(f.url + '/api/conversations/projects' + path, {
      method: 'POST',
      headers: { 'x-studio-caller': 'test', 'x-operator-token': token, 'content-type': 'application/json' },
      body: JSON.stringify(data),
    });
    const body: unknown = await response.json();
    assert.ok(isObj(body) && isObj(body.result), JSON.stringify({ path, body, events: f.events }));
    return body.result;
  }
  let { selection } = await request('', {});
  const setup = { selection, requestId: crypto.randomUUID(), instruction, source: 'working' };
  const { approval } = await request('/task', setup);
  const { taskId, branch, receipt } = await request('/task', { ...setup, approval });
  assert.ok(typeof taskId === 'string' && typeof branch === 'string');
  const run = { selection, taskId, receipt, instruction };
  const plan = await request('/progress', run);
  assert.equal(plan.status, 'plan-approval', JSON.stringify(plan));
  const post = (path: string, fields: Record<string, unknown> = {}) => request('/' + path, { selection, taskId, ...fields });
  return {
    branch,
    receipt: join(f.directory, 'tasks', taskId, 'delivery.json'),
    approve: () => request('/progress', { ...run, binding: plan.binding, decision: 'approve' }),
    post,
    async restart() {
      await f.restart();
      ({ selection } = await request('', {}));
    },
  };
}

for (const single of [false, true]) {
  test(single ? 'one coder still delivers one approved local revision' : 'parallel delivery binds both reviews, preserves inherited work and reconciles an interrupted update once', async t => {
    const options = { single, stale: false };
    const f = await parallelDelivery(options);
    t.after(f.close);
    const original = f.state();
    const task = await prepare(f);
    const { post, branch, receipt } = task;
    const result = await task.approve();
    const { verification } = result;
    assert.ok(isObj(verification) && verification.status === 'approval', JSON.stringify({ result, events: f.events }));
    const events = single ? ['investigator', 'a', 'standards', 'spec'] : ['investigator', 'a', 'b', 'correction', 'standards', 'spec'];
    assert.deepEqual(f.events, events);
    const expected = single ? first : corrected;
    assert.equal(f.checks.at(-1), expected);
    if (!single) {
      assert.ok(f.checks.includes(combined));
      assert.ok(f.checks.filter(text => text === corrected).length >= 2);
    }
    assert.equal(f.diffs.length, 2);
    assert.equal(f.diffs[0], f.diffs[1]);
    for (const diff of f.diffs) {
      assert.match(diff, /\+def valid\(day\): return day <= 30/);
      if (!single) {
        assert.match(diff, /\+def second\(\): return True/);
        assert.match(diff, /\+def last\(\): return True/);
      }
    }
    assert.deepEqual(f.state(), original);
    assert.equal((await post('deliver')).status, 'held');
    assert.equal((await post('verify', { decision: 'approve', binding: verification.binding })).status, 'committed');
    f.laterEdit();
    const before = f.state();
    const offer = await post('deliver');
    assert.equal(offer.status, 'delivery-approval', JSON.stringify(offer));
    assert.equal(offer.diverged, true);
    assert.equal(offer.parent, f.head);
    assert.equal(offer.branch, branch);
    assert.match(String(offer.inherited), /\+captured = 1/);
    assert.match(String(offer.diff), /\+def valid/);
    assert.doesNotMatch(String(offer.diff), /note.py/);
    const approve = { decision: 'approve', binding: offer.binding };
    const deliver = () => post('deliver', approve);
    const checkpoints: string[] = [];
    f.policy.checkpoint = phase => {
      checkpoints.push(phase);
      if (!single && phase === 'after-ref') throw Error('Lost acknowledgement');
    };
    if (!single) {
      options.stale = true;
      assert.equal((await deliver()).status, 'held');
      options.stale = false;
      f.policy.permitted = () => false;
      assert.equal((await deliver()).status, 'held');
      f.policy.permitted = () => true;
      assert.equal(f.git('rev-parse', branch), f.head);
      f.git('update-ref', branch, 'HEAD^');
      assert.equal((await deliver()).status, 'held');
      assert.equal(f.git('rev-parse', branch), f.git('rev-parse', 'HEAD^'));
      assert.deepEqual(checkpoints, []);
      f.git('update-ref', branch, f.head);
      assert.equal((await deliver()).status, 'held');
      assert.equal(f.git('rev-parse', branch), offer.commit);
      assert.equal(existsSync(receipt), false);
      await task.restart();
    }
    assert.equal((await deliver()).status, 'delivered');
    const saved = readFileSync(receipt);
    const record: unknown = JSON.parse(saved.toString());
    assert.ok(isObj(record) && record.operation === offer.binding && record.commit === offer.commit && record.tree === offer.tree);
    assert.equal((await deliver()).status, 'delivered');
    assert.deepEqual(readFileSync(receipt), saved);
    assert.deepEqual(checkpoints, ['before-ref', 'after-ref', 'before-ack']);
    assert.equal(f.git('rev-list', '--parents', '-1', branch), String(offer.commit) + ' ' + f.head);
    assert.equal(f.git('rev-parse', branch + '^{tree}'), f.git('rev-parse', String(offer.reviewed) + '^{tree}'));
    assert.equal(f.git('diff', '--name-only', f.head, branch), 'main.py\nnote.py');
    assert.equal(f.git('show', branch + ':main.py'), expected.trim());
    assert.equal(f.git('show', branch + ':note.py'), 'captured = 1');
    assert.equal(f.git('remote'), '');
    assert.deepEqual(f.state(), before);
    assert.deepEqual(f.events, events);
  });
}

for (const mode of ['failed final check', 'cancelled writers']) {
  test(mode + ' holds parallel delivery across restart', async t => {
    const options: { failFinal: boolean; cancel?: () => Promise<void> } = { failFinal: mode === 'failed final check' };
    const f = await parallelDelivery(options);
    t.after(f.close);
    const before = f.state();
    const task = await prepare(f);
    const stops: unknown[] = [];
    if (!options.failFinal)
      options.cancel = async () => {
        const { stop } = await task.post('activity', { activity: 'en' });
        stops.push((await task.post('progress', { stop })).status);
      };
    const result = await task.approve();
    assert.equal(result.status, 'held', JSON.stringify({ result, events: f.events }));
    if (options.failFinal) {
      assert.ok(f.checks.filter(text => text === corrected).length >= 2);
      assert.deepEqual(f.events, ['investigator', 'a', 'b', 'correction']);
    } else {
      assert.deepEqual(stops, ['stopped']);
      assert.deepEqual(f.events, ['investigator', 'a', 'b']);
    }
    const events = [...f.events];
    assert.equal((await task.post('deliver')).status, 'held');
    await task.restart();
    assert.equal((await task.post('deliver')).status, 'held');
    assert.equal(f.git('rev-parse', task.branch), f.head);
    assert.equal(existsSync(task.receipt), false);
    assert.deepEqual(f.state(), before);
    assert.deepEqual(f.events, events);
  });
}
