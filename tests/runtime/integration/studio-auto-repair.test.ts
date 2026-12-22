import assert from 'node:assert/strict';
import test from 'node:test';
import { clear, question } from './studio-auto-fixture.ts';
import { repairFixture, facts, vetoes, extract, positive, low, unsupported } from './studio-auto-repair-fixture.ts';

async function read(response: Response) {
  assert.equal(response.status, 202);
  return ((await response.json()) as { result: { state: string; activityId: string; target: string; facts: unknown } }).result;
}
test('Auto binds one custom repair and replays the selected workflow before progress', async t => {
  const { ui, send, request, starts, actions, counts } = await repairFixture();
  t.after(() => ui.close());
  const a = await read(await send());
  assert.equal(a.state, 'started');
  assert.equal(a.target, 'Calculator');
  const events = () => request('activity/' + a.activityId).then(r => r.text());
  const stream = await events();
  assert.match(stream, /"workflow":"repair".*Fix bug.*Calculator.*completed/s);
  assert.equal(await events(), stream);
  assert.equal((await read(await send())).activityId, a.activityId);
  assert.deepEqual(starts, [{ profileId: 'python', source: { kind: 'bug', repositoryId: 'calc', checkSetId: 'unit', bugInput: facts }, idempotencyKey: 'rep-' + a.activityId }]);
  assert.deepEqual(counts(), [1, 1, 1]);
  assert.deepEqual(actions, []);
});

test('forced 0.99 repairs require a single explicit imperative before extraction', async t => {
  const { ui, send, counts } = await repairFixture();
  t.after(() => ui.close());
  for (const [i, text] of vetoes.entries()) {
    assert.equal((await read(await send({ text, idempotencyKey: 'negative' + i }))).state, 'manual', text);
    assert.deepEqual(counts(), [i + 1, 0, 0], text);
  }
});

const missing = 'Fix subtraction. Five minus three gives eight';
for (const scenario of ['unchanged', 'edited', 'missing', 'low missing', 'unresolved', 'vetoed edit'])
  test('Auto draft: ' + scenario, async t => {
    const { ui, policy, counts, send, request } = await repairFixture();
    t.after(() => ui.close());
    const partial = ['missing', 'low missing', 'unresolved'].includes(scenario);
    if (!['missing', 'unresolved'].includes(scenario)) policy.decision = low;
    const a = await read(await send({ text: partial ? missing : positive }));
    assert.equal(a.state, 'clarify');
    assert.deepEqual(counts(), [1, 1, 0]);
    assert.equal((await send({ mode: 'repair', version: 2 })).status, 409);
    const text = partial ? (scenario === 'unresolved' ? 'Nothing else' : 'two') : scenario === 'edited' ? positive + '.' : scenario === 'vetoed edit' ? positive + ' then review it' : positive;
    const reply = { text, version: 2 };
    const [one, two] = await Promise.all([send(reply), send(reply)]);
    for (const response of [one, two]) assert.equal((await read(response)).activityId, a.activityId);
    assert.equal((await send({ ...reply, text: 'different' })).status, 409);
    if (scenario === 'low missing') {
      assert.equal((await read(await send(reply))).state, 'clarify');
      assert.deepEqual(counts(), [1, 2, 0]);
      assert.equal((await read(await send({ version: 3, text: missing + '\ntwo' }))).state, 'started');
    }
    const stopped = ['unresolved', 'vetoed edit'].includes(scenario);
    assert.equal((await read(await send(reply))).state, stopped ? 'manual' : 'started');
    const events = await (await request('activity/' + a.activityId)).text();
    assert.match(events, stopped ? /failed/ : /completed/);
    assert.deepEqual(counts(), [1, scenario === 'unchanged' || scenario === 'vetoed edit' ? 1 : 2, stopped ? 0 : 1]);
  });

test('lost owner receipt locks both manual repair paths and fresh keys', async t => {
  const { ui, send, draft, request, options, counts, policy, first } = await repairFixture();
  t.after(() => ui.close());
  options.lose = true;
  const a = await read(await send());
  assert.match(await (await request('activity/' + a.activityId)).text(), /status_unknown/);
  assert.equal((await read(await send())).state, 'unknown');
  for (const mode of ['auto', 'repair']) assert.equal((await send({ mode, idempotencyKey: 'fresh' })).status, 409);
  assert.equal((await request('conversations/repairs', { selection: draft.selection, bugInput: facts, idempotencyKey: 'new' })).status, 409);
  assert.equal((await request('conversations/intake', { action: 'status', idempotencyKey: draft.idempotencyKey }, 'other')).status, 404);
  assert.deepEqual(counts(), [1, 1, 1]);
  policy.decision = clear;
  const q = await read(await send({ selection: first, text: question, idempotencyKey: 'unrelated' }));
  assert.match(await (await request('activity/' + q.activityId)).text(), /answered/);
  assert.deepEqual(counts(), [2, 1, 1]);
});

test('one composer distinguishes cited question, unsupported request, and incompatible target', async t => {
  const { ui, policy, send, first, request, counts, questions } = await repairFixture();
  t.after(() => ui.close());
  policy.decision = clear;
  const a = await read(await send({ selection: first, text: question }));
  assert.match(await (await request('activity/' + a.activityId)).text(), /answered/);
  assert.equal((await read(await send({ text: question, idempotencyKey: 'repair-only' }))).state, 'manual');
  policy.decision = unsupported;
  assert.equal((await read(await send({ text: 'Deploy the site', idempotencyKey: 'other' }))).state, 'manual');
  assert.deepEqual(questions, [{ repositoryId: 'other', question, expectedSessionVersion: 1 }]);
  assert.deepEqual(counts(), [3, 0, 0]);
});
test('manual calculator with Auto disabled skips classification', async t => {
  const { ui, send, counts, request } = await repairFixture(false);
  t.after(() => ui.close());
  assert.equal((await read(await send())).state, 'manual');
  const a = await read(await send({ mode: 'repair', idempotencyKey: 'manual' }));
  assert.match(await (await request('activity/' + a.activityId)).text(), /completed/);
  assert.deepEqual(counts(), [0, 1, 1]);
});
for (const reason of ['timeout', 'cancel', 'target', 'invalid', 'failure'])
  test('Auto stops at extraction: ' + reason, async t => {
    const { ui, options, target, send, request, counts, calls, classifications } = await repairFixture();
    t.after(() => ui.close());
    const entered = Promise.withResolvers<undefined>(),
      release = Promise.withResolvers<undefined>();
    if (reason === 'timeout') options.timeoutMs = 25;
    options.extract = async (input, signal) => {
      entered.resolve(undefined);
      if (reason === 'failure') throw Error('sentinel');
      if (reason === 'invalid') return { ...extract(input), approve: true };
      if (reason === 'timeout') await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      await release.promise;
      return extract(input);
    };
    const pending = send();
    await entered.promise;
    if (reason === 'target') target.revision = 'changed';
    if (reason === 'cancel') await request('conversations/intake', { action: 'cancel', idempotencyKey: 'draft1' });
    release.resolve(undefined);
    const a = await read(await pending);
    assert.equal(a.state, reason === 'cancel' ? 'cancelled' : 'manual');
    const stream = await (await request('activity/' + a.activityId)).text();
    assert.doesNotMatch(JSON.stringify([calls, classifications, stream]), /controlled-operator|sentinel|selection/);
    assert.deepEqual(counts(), [1, 1, 0]);
  });
for (const directionVersion of [1, 4])
  test('Auto binds resume direction version ' + directionVersion + ' before continuing from version 2', async t => {
    const { ui, options, send, request, actions, starts } = await repairFixture();
    t.after(() => ui.close());
    options.phase = 2;
    options.directionVersion = directionVersion;
    const base = 'conversations/repairs/exp1';
    const start = await read(await send());
    assert.match(await (await request('activity/' + start.activityId)).text(), /approval_pending/);
    options.mode = 'approved';
    const response = await request(base + '/continue', { kind: 'resume', expectedTaskVersion: 2, expectedControlVersion: 2, idempotencyKey: 'resume', decisionRef: 'decision2' });
    if (directionVersion === 1) {
      assert.equal(response.status, 502);
      assert.deepEqual(actions, ['resume']);
    } else {
      const resume = await read(response);
      const stream = await (await request('activity/' + resume.activityId)).text();
      assert.match(stream, /direction_recorded.*status_unknown/s);
      assert.doesNotMatch(stream, /"kind":"completed"/);
      assert.deepEqual(actions, ['resume', 'continue']);
      assert.equal((await request(base)).status, 502);
      options.phase = 4;
      assert.equal((await request(base)).status, 200);
    }
    assert.equal(starts.length, 1);
  });

for (const decision of ['approve', 'reject'])
  test('Auto holds for current inspections and explicit continuation: ' + decision, async t => {
    const { ui, options, send, request, counts, actions } = await repairFixture();
    t.after(() => ui.close());
    options.phase = 1;
    const base = 'conversations/repairs/exp1';
    async function events(response: Response) {
      const a = await read(response);
      return (await request('activity/' + a.activityId)).text();
    }
    assert.match(await events(await send()), /Fix bug for Calculator.*proposed_plan.*approval_pending/s);
    assert.deepEqual(actions, []);
    for (const phase of [1, 2]) {
      const inspection = await (await request(base + '/approval')).text();
      assert.match(inspection, /first.*second/);
      const body = { decision, presentationDigest: 'sha256:' + (phase === 1 ? 'a' : 'b').repeat(64), expectedVersion: phase, idempotencyKey: 'd' + phase };
      assert.equal((await request(base + '/decision', { ...body, expectedVersion: phase + 1 })).status, 409);
      const recorded = await events(await request(base + '/decision', body));
      assert.equal(options.phase, phase);
      const resume = { kind: 'resume', expectedTaskVersion: phase, expectedControlVersion: phase, idempotencyKey: 'r' + phase, decisionRef: 'decision' + phase };
      if (decision === 'reject') {
        assert.match(recorded, /rejected/);
        assert.equal((await request(base + '/continue', resume)).status, 409);
        assert.deepEqual(actions, ['reject']);
        break;
      }
      assert.match(recorded, /approval_recorded/);
      const a = await read(await request(base + '/continue', resume));
      await (await request('activity/' + a.activityId)).body?.cancel();
      const stream = await (await request('activity/' + a.activityId)).text();
      assert.match(stream, phase === 1 ? /patch_applied.*diff_available.*approval_pending/s : /verify.*completed/s);
      assert.match(await (await request(base)).text(), /return a-b/);
    }
    if (decision === 'approve') assert.deepEqual(actions, ['approve', 'resume', 'continue', 'approve', 'resume', 'continue']);
    assert.deepEqual(counts(), [1, 1, 1]);
  });

test('normalized imperative and whole words allow a repair without changing its source spans', async t => {
  const { ui, send, options, counts, request, starts } = await repairFixture();
  t.after(() => ui.close());
  const goal = '\uff26\uff29\uff38   order';
  const text = goal + positive.slice(facts.goal.length);
  options.extract = async input => ({ ...extract(input), goal: { start: 0, end: goal.length, text: goal } });
  const a = await read(await send({ text }));
  assert.match(await (await request('activity/' + a.activityId)).text(), /completed/);
  assert.deepEqual(counts(), [1, 1, 1]);
  assert.deepEqual(starts, [{ profileId: 'python', source: { kind: 'bug', repositoryId: 'calc', checkSetId: 'unit', bugInput: { ...facts, goal } }, idempotencyKey: 'rep-' + a.activityId }]);
});
test('failed delivery preserves current diff and failed verification evidence', async t => {
  const { ui, send, options, request, counts } = await repairFixture();
  t.after(() => ui.close());
  options.experiment = {
    id: 'exp1',
    version: 1,
    status: 'failed',
    milestones: [
      { kind: 'patch_applied', outcome: 'success' },
      { kind: 'verification_completed', outcome: 'failure', summary: 'Subtraction failed' },
      { kind: 'task_completed', outcome: 'failure', summary: 'Delivery withheld' },
    ],
    workflowReport: { diff: { patch: '+ corrected subtraction' }, failureReasons: ['Delivery withheld'] },
  };
  const a = await read(await send());
  const stream = await (await request('activity/' + a.activityId)).text();
  assert.match(stream, /diff_available.*failed/s);
  const state = await (await request('conversations/repairs/exp1')).text();
  for (const value of ['Subtraction failed', 'Delivery withheld', 'corrected subtraction']) assert.ok(state.includes(value));
  assert.deepEqual(counts(), [1, 1, 1]);
});
