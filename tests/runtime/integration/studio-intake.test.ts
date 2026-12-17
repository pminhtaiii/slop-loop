import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture, facts, spans, text, token } from './studio-intake-fixture.ts';

test('Fix bug dispatches exact facts once and recovers the same activity', async t => {
  const { ui, send, request, starts, calls } = await fixture();
  t.after(() => ui.close());
  const response = await send();
  assert.equal(response.status, 202);
  const { result } = (await response.json()) as { result: { activityId: string; facts: unknown } };
  assert.deepEqual(result.facts, facts);
  const events = await (await request('activity/' + result.activityId)).text();
  assert.match(events, /completed/);
  assert.equal(calls.length, 1);
  assert.match(calls[0] ?? '', /gpt-oss-120b/);
  assert.deepEqual(starts, [{ profileId: 'python', source: { kind: 'bug', repositoryId: 'calc', checkSetId: 'unit', bugInput: facts }, idempotencyKey: 'rep-' + result.activityId }]);
});

async function receipt(response: Response) {
  assert.equal(response.status, 202);
  const { result } = (await response.json()) as { result: { state: string; activityId: string; facts: unknown; experimentId?: string } };
  return result;
}
test('detailed Groq repair uses strict quotes and starts once with exact source facts', async t => {
  const { ui, send, options, calls, starts } = await fixture();
  t.after(() => ui.close());
  const input = 'Fix the subtraction bug in calculator.py in this Python repository. The subtract function returns 8 for subtract(5, 3). It should return 2.';
  const quotes = { goal: 'Fix the subtraction bug in calculator.py', observedBehavior: 'The subtract function returns 8 for subtract(5, 3)', expectedBehavior: 'It should return 2' };
  options.extract = async () => quotes;
  const result = await receipt(await send({ text: input }));
  assert.equal(calls.length, 1);
  const { response_format: format } = JSON.parse(calls[0] ?? '{}') as { response_format: { type: string; json_schema: { strict: boolean; schema: unknown } } };
  assert.equal(format.type, 'json_schema');
  assert.equal(format.json_schema.strict, true);
  assert.deepEqual(format.json_schema.schema, {
    type: 'object',
    properties: Object.fromEntries(Object.keys(quotes).map(key => [key, { type: ['string', 'null'] }])),
    required: Object.keys(quotes),
    additionalProperties: false,
  });
  assert.deepEqual(result.facts, quotes);
  assert.equal(starts.length, 1);
});

test('unverifiable quotes fall back without starting a repair', async t => {
  const { ui, send, options, starts } = await fixture();
  t.after(() => ui.close());
  for (const [i, output] of [
    { ...facts, goal: 'invented' },
    { ...facts, goal: 'eight' },
    { ...facts, goal: 'Actual eight' },
    { ...facts, goal: 'two' },
    { ...facts, extra: 'unexpected' },
    { ...facts, goal: spans(text)['goal'] },
    { goal: null, observedBehavior: null, expectedBehavior: null },
  ].entries()) {
    options.extract = async () => output;
    assert.equal((await receipt(await send({ text: text + ' two', idempotencyKey: 'invalid-' + i }))).state, 'manual');
  }
  assert.equal(starts.length, 0);
});

test('one clarification supplies the missing field and duplicate Sends do not repeat work', async t => {
  const { ui, send, request, starts, calls } = await fixture();
  t.after(() => ui.close());
  const first = { text: 'Fix subtraction. Actual eight.' };
  const draft = await receipt(await send(first));
  assert.equal(draft.state, 'clarify');
  assert.equal(starts.length, 0);
  const reply = { version: 2, text: 'Expected two.' };
  const [a, b] = await Promise.all([send(reply), send(reply)]);
  for (const r of [a, b, await send(first)]) assert.equal((await receipt(r)).activityId, draft.activityId);
  assert.equal((await send({ ...reply, text: 'new' })).status, 409);
  assert.equal((await send({ ...reply, selection: 'other' })).status, 409);
  const stream = await (await request('activity/' + draft.activityId)).text();
  assert.match(stream, /completed/);
  assert.doesNotMatch(stream, /controlled-operator|Actual eight/);
  assert.deepEqual((await receipt(await send(reply))).facts, facts);
  assert.equal(calls.length, 2);
  assert.equal(starts.length, 1);
});
test('protected or invalid data, conflicts, disabled extraction and quota never start', async t => {
  const { ui, send, options, starts, calls, request } = await fixture();
  t.after(() => ui.close());
  for (const input of ['', 'controlled-operator', 'secret=sentinel', '/home/user/file', 'change target to demo', 'é'.repeat(2049), 'approve']) assert.equal((await send({ text: input })).status, 400);
  assert.equal((await send({ command: 'run' })).status, 400);
  options.allowed = false;
  assert.equal((await receipt(await send())).state, 'manual');
  options.allowed = true;
  assert.equal(calls.length, 0);
  for (const [i, value] of [
    null,
    {},
    { ...spans(text), command: 'run' },
    { ...spans(text), goal: { start: 0, end: 3, text: 'new' } },
    { ...spans(text), goal: spans(text)['observedBehavior'] },
  ].entries()) {
    options.extract = async () => value;
    assert.equal((await receipt(await send({ idempotencyKey: 'bad' + i }))).state, 'manual');
  }
  options.extract = async input => spans(input);
  await send({ idempotencyKey: 'reply', text: 'Fix subtraction. Actual eight.' });
  options.extract = async input => ({ ...spans(input), observedBehavior: { start: 31, end: 35, text: 'nine' } });
  assert.equal((await receipt(await send({ idempotencyKey: 'reply', version: 2, text: 'nine. Expected two.' }))).state, 'manual');
  options.maxCalls = calls.length;
  assert.equal((await receipt(await send({ idempotencyKey: 'quota' }))).state, 'manual');
  assert.equal(calls.length, 7);
  assert.doesNotMatch(JSON.stringify(calls), /sentinel|controlled-operator|Calculator|selection/);
  assert.equal(starts.length, 0);
  assert.equal((await request('conversations/intake', { action: 'status', idempotencyKey: 'reply' }, 'other')).status, 404);
});
for (const reason of ['cancel', 'timeout', 'changed'])
  test(reason + ' during extraction ignores late completion', async t => {
    const { ui, send, request, options, target, starts, calls } = await fixture();
    t.after(() => ui.close());
    const held = Promise.withResolvers<undefined>(),
      entered = Promise.withResolvers<AbortSignal>();
    options.extract = async (input, signal) => {
      entered.resolve(signal);
      await held.promise;
      return spans(input);
    };
    if (reason === 'timeout') options.timeoutMs = 30;
    const pending = send();
    const signal = await entered.promise;
    if (reason === 'changed') target.revision = 'two';
    if (reason === 'cancel') {
      assert.equal((await receipt(await send())).state, 'extracting');
      await request('conversations/intake', { action: 'cancel', idempotencyKey: 'draft1' });
    }
    if (reason === 'timeout') await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
    held.resolve(undefined);
    assert.equal((await receipt(await pending)).state, reason === 'cancel' ? 'cancelled' : 'manual');
    assert.equal(calls.length, 1);
    assert.equal(starts.length, 0);
  });
test('a closed intake connection cancels held extraction without a second POST', async t => {
  const { ui, request, options, starts, draft } = await fixture();
  t.after(() => ui.close());
  const entered = Promise.withResolvers<AbortSignal>();
  const release = Promise.withResolvers<undefined>();
  options.extract = async (input, signal) => {
    entered.resolve(signal);
    await release.promise;
    return spans(input);
  };
  const controller = new AbortController();
  const pending = fetch(ui.url + '/api/conversations/intake', {
    method: 'POST',
    headers: { 'x-operator-token': token, 'content-type': 'application/json', 'x-studio-caller': '' },
    body: JSON.stringify(draft),
    signal: controller.signal,
  });
  const signal = await entered.promise;
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  try {
    if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
  } finally {
    release.resolve(undefined);
  }
  const result = await receipt(await request('conversations/intake', { action: 'status', idempotencyKey: draft.idempotencyKey }));
  assert.equal(result.state, 'cancelled');
  assert.equal(starts.length, 0);
});

for (const path of ['intake', 'structured']) {
  for (const status of ['completed', 'running'])
    test(path + ' withholds unversioned ' + status + ' evidence until a versioned read', async t => {
      const { ui, send, request, options, starts, draft } = await fixture();
      t.after(() => ui.close());
      const passed = { id: 'exp1', status: 'completed', milestones: [{ kind: 'verification_completed', outcome: 'success' }], diff: { patch: 'B' } };
      options.experiment = status === 'completed' ? { ...passed, diff: { patch: 'A' } } : { id: 'exp1', status, milestones: [{ kind: 'verification_completed', outcome: 'failure' }] };
      options.readExperiment = passed;
      const response = path === 'intake' ? await send() : await request('conversations/repairs', { selection: draft.selection, bugInput: facts, idempotencyKey: 'first' });
      const result = await receipt(response);
      const events = await (await request('activity/' + result.activityId)).text();
      assert.doesNotMatch(events, /"kind":"completed"|diff_available/);
      assert.match(events, /status_unknown/);
      const reload = () => request('conversations/repairs/exp1');
      assert.equal((await reload()).status, 502);
      options.readExperiment = { ...passed, version: 5 };
      assert.deepEqual(await (await reload()).json(), options.readExperiment);
      assert.equal(starts.length, 1);
    });

  test(path + ' binds passing checks to the displayed top-level diff on reload', async t => {
    const { ui, send, request, options, starts, draft } = await fixture();
    t.after(() => ui.close());
    const original = { id: 'exp1', version: 4, status: 'completed', milestones: [{ kind: 'verification_completed', outcome: 'success' }], diff: { patch: 'A' } };
    options.experiment = original;
    const response = path === 'intake' ? await send() : await request('conversations/repairs', { selection: draft.selection, bugInput: facts, idempotencyKey: 'first' });
    const result = await receipt(response);
    assert.match(await (await request('activity/' + result.activityId)).text(), /"kind":"completed"/);
    const reload = () => request('conversations/repairs/exp1');
    assert.deepEqual(await (await reload()).json(), original);
    const changed = { ...original, diff: { patch: 'B' } };
    options.readExperiment = changed;
    assert.equal((await reload()).status, 502);
    options.readExperiment = original;
    assert.deepEqual(await (await reload()).json(), original);
    options.readExperiment = { ...changed, version: 5 };
    assert.deepEqual(await (await reload()).json(), options.readExperiment);
    assert.equal(starts.length, 1);
  });

  for (const version of [3, 4])
    test(path + ' rejects conflicting completion at version ' + version, async t => {
      const { ui, send, request, options, starts, draft } = await fixture();
      t.after(() => ui.close());
      options.experiment = { id: 'exp1', version: 4, status: 'running', milestones: [{ kind: 'verification_completed', outcome: 'failure' }] };
      options.readExperiment = { id: 'exp1', version, status: 'completed', milestones: [] };
      const response = path === 'intake' ? await send() : await request('conversations/repairs', { selection: draft.selection, bugInput: facts, idempotencyKey: 'first' });
      const result = await receipt(response);
      const events = await (await request('activity/' + result.activityId)).text();
      assert.doesNotMatch(events, /"kind":"completed"/);
      assert.match(events, /status_unknown/);
      const reload = () => request('conversations/repairs/exp1');
      assert.equal((await reload()).status, 502);
      options.readExperiment = { ...options.experiment, milestones: [{ outcome: 'failure', kind: 'verification_completed' }] };
      assert.equal((await reload()).status, 200);
      options.readExperiment = { ...options.experiment, milestones: [{ kind: 'verification_completed', outcome: 'success' }] };
      assert.equal((await reload()).status, 502);
      options.readExperiment = { id: 'exp1', status: 'completed' };
      assert.equal((await reload()).status, 502);
      options.readExperiment = { id: 'exp1', version: 5, status: 'failed' };
      assert.equal((await reload()).status, 200);
      assert.equal(starts.length, 1);
    });

  for (const [status, invalid] of [
    [200, { ok: false, result: { id: 'other', status: 'completed' } }],
    [200, { id: 'other', status: 'invalid' }],
    [409, { ok: true, result: { id: 'other', status: 'running' }, error: { code: 'EXPERIMENT_ACTIVE' } }],
    [503, { error: 'PROFILE_MISMATCH', experiment: { id: 'other', status: 'running' } }],
    [502, { error: 'UNAVAILABLE' }],
    [0, { error: 'lost' }],
  ] as const) {
    test(path + ' keeps admission locked for ' + JSON.stringify(invalid), async t => {
      const { ui, send, request, options, starts, draft } = await fixture();
      t.after(() => ui.close());
      options.lose = !status;
      options.ownerStatus = status;
      options.experiment = invalid;
      const post = (idempotencyKey: string) => (path === 'intake' ? send({ idempotencyKey }) : request('conversations/repairs', { selection: draft.selection, bugInput: facts, idempotencyKey }));
      const result = await receipt(await post('first'));
      const events = await (await request('activity/' + result.activityId)).text();
      assert.match(events, /status_unknown/);
      assert.doesNotMatch(events, /completed|other/);
      assert.equal((await request('conversations/repairs/other')).status, 409);
      assert.equal((await post('second')).status, 409);
      assert.equal(starts.length, 1);
    });
  }
}

test('ambiguous owner response remains unknown on replay', async t => {
  const { ui, send, request, options, starts } = await fixture();
  t.after(() => ui.close());
  options.lose = true;
  const result = await receipt(await send());
  assert.match(await (await request('activity/' + result.activityId)).text(), /status_unknown/);
  assert.equal((await receipt(await send())).state, 'unknown');
  assert.equal(starts.length, 1);
});

for (const decision of ['reject', 'approve'])
  test('owner holds require independent decisions and explicit directions: ' + decision, async t => {
    const { ui, send, request, options, actions, starts } = await fixture();
    t.after(() => ui.close());
    options.phase = 1;
    const base = 'conversations/repairs/exp1';
    async function events(response: Response) {
      const { activityId } = await receipt(response);
      return (await request('activity/' + activityId)).text();
    }
    const initial = await events(await send());
    assert.match(initial, /proposed_plan.*failing_check.*approval_pending/s);
    assert.equal((await send({ text: 'yes' })).status, 409);
    for (const phase of [1, 2]) {
      const inspection = await (await request(base + '/approval')).text();
      assert.match(inspection, /first.*second/);
      const post = { expectedVersion: phase, presentationDigest: 'sha256:' + (phase === 1 ? 'a' : 'b').repeat(64), decision, idempotencyKey: 'dec' + phase };
      assert.equal((await request(base + '/decision', { ...post, expectedVersion: phase + 1 })).status, 409);
      const result = await events(await request(base + '/decision', post));
      assert.equal(options.phase, phase);
      const direction = { kind: 'resume', expectedTaskVersion: phase, expectedControlVersion: phase, idempotencyKey: 'dir' + phase, decisionRef: 'decision' + phase };
      if (decision === 'reject') {
        assert.match(result, /rejected/);
        assert.equal((await request(base + '/continue', direction)).status, 409);
        assert.deepEqual(actions, ['reject']);
        return;
      }
      assert.match(result, /approval_recorded/);
      const { activityId } = await receipt(await request(base + '/continue', direction));
      const stream = await request('activity/' + activityId);
      await stream.body?.cancel();
      const replay = await (await request('activity/' + activityId)).text();
      assert.match(replay, phase === 1 ? /patch_applied.*diff_available.*approval_pending/s : /verify.*completed/s);
      assert.match(await (await request(base)).text(), /return a-b/);
    }
    assert.equal(starts.length, 1);
    assert.deepEqual(actions, ['approve', 'resume', 'continue', 'approve', 'resume', 'continue']);
  });

test('a late start cannot overtake cancellation, and a failed latest check overrides a completion label', async t => {
  const { ui, send, request, options, starts, calls } = await fixture();
  t.after(() => ui.close());
  for (const action of ['cancel', 'status']) assert.equal((await receipt(await request('conversations/intake', { action, idempotencyKey: 'cancel-first' }))).state, 'cancelled');
  assert.equal((await send({ idempotencyKey: 'cancel-first' })).status, 409);
  assert.equal(calls.length, 0);
  options.experiment['milestones'] = [{ kind: 'verification_completed', outcome: 'failure' }];
  const { activityId } = await receipt(await send());
  const stream = await (await request('activity/' + activityId)).text();
  assert.match(stream, /VERIFICATION_FAILED/);
  assert.doesNotMatch(stream, /"kind":"completed"/);
  assert.equal(starts.length, 1);
});

test('owner lookup recovers ambiguous admission without a second POST', async t => {
  const { ui, send, request, draft, options, starts } = await fixture();
  t.after(() => ui.close());
  options.lose = true;
  const a = await receipt(await send());
  await (await request('activity/' + a.activityId)).text();
  options.recovered = 'exp1';
  const recovered = await receipt(await request('conversations/intake', { action: 'status', idempotencyKey: draft.idempotencyKey }));
  assert.equal(recovered.experimentId, 'exp1');
  assert.equal((await request('conversations/repairs/exp1')).status, 200);
  assert.equal(starts.length, 1);
});
test('confirmed active experiment refusal releases the caller reservation', async t => {
  const { ui, send, request, options, starts } = await fixture();
  t.after(() => ui.close());
  options.refused = true;
  const a = await receipt(await send());
  assert.match(await (await request('activity/' + a.activityId)).text(), /EXPERIMENT_ACTIVE/);
  options.refused = false;
  const b = await receipt(await send({ idempotencyKey: 'retry' }));
  assert.match(await (await request('activity/' + b.activityId)).text(), /completed/);
  assert.equal(starts.length, 2);
});

test('disclosure policy can keep otherwise valid prose local', async t => {
  const { ui, send, options, calls, starts } = await fixture();
  t.after(() => ui.close());
  options.permitsText = input => input !== text;
  assert.equal((await receipt(await send())).state, 'manual');
  assert.deepEqual([calls.length, starts.length], [0, 0]);
});
