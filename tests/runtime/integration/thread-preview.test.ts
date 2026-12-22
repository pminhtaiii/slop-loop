import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewFixture } from './thread-preview-fixture.ts';
import { positive } from './studio-auto-repair-fixture.ts';
import { token } from './studio-intake-fixture.ts';
for (const mode of ['live', 'buffered', 'timeout', '429', 'missing'] as const) {
  test('Thread specialist activity and owner settlement: ' + mode, { timeout: 30000 }, async () => {
    const f = await previewFixture(mode);
    const headers = { 'x-operator-token': token, 'x-studio-thread': '1', 'x-studio-preview': 'thread01', 'content-type': 'application/json' };
    const api = f.ui.url + '/api/';
    const key = crypto.randomUUID();
    const send = (body: object, caller = '') =>
      fetch(api + 'conversations/intake', { method: 'POST', headers: { ...headers, ...(caller ? { 'x-studio-caller': caller } : {}) }, body: JSON.stringify({ ...body, idempotencyKey: key }) });
    try {
      const target = (await (await fetch(api + 'conversations/targets', { headers })).json()) as { result: [{ selection: string }] };
      const start = await send({ selection: target.result[0].selection, text: positive, version: 1, mode: 'auto' });
      assert.equal(start.status, 202);
      const { activityId } = ((await start.json()) as { result: { activityId: string } }).result;
      const url = api + 'activity/' + activityId;
      assert.equal((await fetch(url, { headers: { ...headers, 'x-studio-caller': 'another' } })).status, 403);
      assert.equal((await fetch(url)).ok, false);

      const stream = await fetch(url, { headers });
      f.release.resolve(undefined);
      f.finish.resolve(undefined);
      const wire = await stream.text();
      assert.match(wire, /specialist_turn/);
      assert.match(wire, /Assigned to Investigator/);
      assert.doesNotMatch(wire, /private-|controlled-test-key|I will trace/);
      if (mode === 'live' || mode === 'buffered') {
        assert.match(wire, /"summary":"I will inspect the failure."/);
        assert.doesNotMatch(wire, /specialist_interrupted/);
      } else assert.match(wire, /specialist_interrupted/);
      if (mode === 'buffered') assert.doesNotMatch(wire, /event: preview/);
      const replay = await (await fetch(url, { headers })).text();
      assert.doesNotMatch(replay, /event: preview|event: repair-run|private-|controlled-test-key/);
      assert.deepEqual(f.effects, ['/api/experiments']);
      assert.deepEqual(f.metrics, { calls: 1, settles: 1 });
      const known = mode === 'live' || mode === 'buffered';
      assert.deepEqual(f.counters(), {
        taskId: 'task1',
        runId: 'run1',
        calls: 1,
        inputTokensCharged: known ? 37 : f.request.maxInputTokens,
        outputTokensCharged: known ? 153 : f.request.maxOutputTokens,
      });
    } finally {
      await f.close();
    }
  });
}
