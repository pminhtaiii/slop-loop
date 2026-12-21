import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activityFixture } from './thread-activity-fixture.ts';
import { positive } from './studio-auto-repair-fixture.ts';
import { token } from './studio-intake-fixture.ts';
import { admit } from '../../../src/foundation/deepseek-transport-request.ts';
import { DEEPSEEK_REVIEW_PROMPT } from '../../../src/foundation/deepseek-review-profile.ts';
import { buildTransportPayload } from '../../../src/foundation/model.ts';
import { buildReviewerSnapshot } from '../../../src/foundation/reviewer.ts';
import { roleForPurpose } from '../../../src/runtime/specialist-commentary.ts';
import { createFixtureBugTask, createFixtureProviderRequest, createFixtureTaskState, createFixtureSourceEvidence } from '../support/uc03/port-fixtures.ts';

test('admitted specialist requests separate bounded inspection and patch proposals from read-only review', () => {
  const pricing = { inputRate: 1, outputRate: 1, cacheRate: 1, overheadRate: 0, denominator: 1 };
  const task = createFixtureBugTask();
  const limits = { maxInputTokens: 50000, maxBillableTokens: 60000, maxCostUsd: 1 };
  const endpoint = 'https://host.invalid/messages';
  for (const purpose of ['propose-plan', 'propose-patch', 'propose-repair'] as const) {
    const request = createFixtureProviderRequest({ ...limits, purpose });
    const payload = buildTransportPayload(createFixtureTaskState({ evidenceRefs: ['src/calculator.py'] }), [createFixtureSourceEvidence()], request);
    const result = admit(payload, pricing, endpoint);
    assert.ok(result.ok);
    assert.equal(roleForPurpose(purpose), purpose === 'propose-plan' ? 'investigator' : 'coder');
    const body = JSON.parse(result.body);
    assert.equal('tools' in body, false);
    assert.equal(JSON.parse(body.messages[0].content).request.purpose, purpose);
    for (const name of ['list_dir', 'read_file', 'search_code', 'run_check']) assert.ok(body.system.includes(name));
    assert.match(body.system, purpose === 'propose-plan' ? /propose-plan\/propose-replan, reply with inspect, propose-plan/ : /propose-patch\/propose-repair, reply with inspect or propose-patch/);
  }
  const request = createFixtureProviderRequest({ ...limits, role: 'reviewer', purpose: 'final-review' });
  const diff = '--- a/src/calculator.py\n+++ b/src/calculator.py\n@@ -1 +1 @@\n-return a+b\n+return a-b\n';
  const check = createFixtureSourceEvidence({ path: 'checks/unit.txt', boundedExcerpt: 'unit passed' });
  const snapshot = buildReviewerSnapshot(task, diff, [check], check.revisionDigest, { runId: request.runId, expectedTaskStateVersion: 1 });
  const payload = buildTransportPayload(snapshot.state, snapshot.evidence, request);
  const result = admit(payload, pricing, endpoint, { ...DEEPSEEK_REVIEW_PROMPT, maxOutputBytes: 16384, maxResponseBytes: 131072 });
  assert.ok(result.ok);
  const body = JSON.parse(result.body);
  assert.equal('tools' in body, false);
  assert.equal(body.messages.length, 1);
  assert.equal(body.messages[0].role, 'user');
  const content = JSON.parse(body.messages[0].content);
  assert.deepEqual(content.task.acceptanceCriteria, task.acceptanceCriteria);
  assert.equal(content.request.role, 'reviewer');
  assert.equal(content.request.purpose, 'final-review');
  assert.equal('plan' in content.task, false);
  assert.equal('evidenceRefs' in content.task, false);
  assert.deepEqual(
    content.untrustedEvidence.map((item: { content: string }) => item.content),
    [check.boundedExcerpt, diff],
  );
});

for (const outcome of ['unknown', 'completed'] as const) {
  test('Thread activity binds early events and stop to one caller: ' + outcome, { timeout: 25000 }, async () => {
    const f = await activityFixture({ stop: true });
    const headers = { 'x-operator-token': token, 'x-studio-thread': '1', 'content-type': 'application/json' };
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
      assert.equal(stream.status, 200);
      assert.ok(stream.body);
      let buffer = '';
      for await (const chunk of stream.body.pipeThrough(new TextDecoderStream())) {
        buffer += chunk;
        if (buffer.includes('"stage":"tool"')) break;
      }
      assert.equal(buffer.match(/Assigned to Investigator/g)?.length, 1, buffer);
      assert.match(buffer, /"experimentId":"task1"/);
      assert.deepEqual(f.stopped, []);
      assert.equal((await send({ action: 'stop' }, 'another')).status, 409);
      const stopping = send({ action: 'stop' });
      const repeat = send({ action: 'stop' });
      f.confirmation.resolve(outcome);
      for (const response of await Promise.all([stopping, repeat])) {
        assert.deepEqual(await response.json(), { ok: true, result: { activityId, outcome } });
      }
      assert.deepEqual(f.stopped, ['task1']);
      const cursor = Array.from(buffer.matchAll(/^id: (\d+)/gm)).at(-1)?.[1];
      assert.ok(cursor);
      const replay = await fetch(url, { headers: { ...headers, 'last-event-id': cursor } });
      f.release.resolve(undefined);
      f.finish.resolve(undefined);
      const rest = await replay.text();
      assert.ok(rest.includes('Address the review findings'));
      assert.doesNotMatch(rest, /Assigned to Investigator/);
      let index = Number(cursor);
      for (const id of rest.matchAll(/^id: (\d+)/gm)) assert.equal(Number(id[1]), ++index);
      assert.deepEqual(f.effects, ['/api/experiments']);
    } finally {
      await f.close();
    }
  });
}
