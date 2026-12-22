import { test } from 'node:test';
import assert from 'node:assert/strict';
import { outcomeFixture } from './thread-outcome-fixture.ts';
import { positive } from './studio-auto-repair-fixture.ts';
import { token } from './studio-intake-fixture.ts';

test('Only the operator can inspect the delivered patch and repeated reads do not continue the repair', async () => {
  const { ui, actions } = await outcomeFixture();
  try {
    const api = (path: string, body?: unknown, caller = '') =>
      fetch(ui.url + '/api/' + path, {
        headers: { 'x-operator-token': token, 'x-studio-thread': '1', 'content-type': 'application/json', 'x-studio-caller': caller },
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      });
    const result = async (path: string, body?: unknown) => {
      const response = await api(path, body);
      assert.ok(response.ok, path + response.status);
      return ((await response.json()) as { result: Record<string, unknown> }).result;
    };
    const targets = await result('conversations/targets');
    assert.ok(Array.isArray(targets));
    const { selection } = targets[0] as { selection: string };
    const start = await result('conversations/intake', { selection, text: positive, idempotencyKey: crypto.randomUUID(), version: 1, mode: 'auto' });
    assert.match(await (await api('activity/' + start.activityId)).text(), /approval_pending/);
    const path = 'conversations/repairs/exp1';
    await result(path + '/approval');
    await result(path + '/decision', { decision: 'approve', presentationDigest: 'sha256:' + 'a'.repeat(64), expectedVersion: 1, idempotencyKey: crypto.randomUUID() });
    const resumed = await result(path + '/continue', { kind: 'resume', decisionRef: 'event1', expectedTaskVersion: 2, expectedControlVersion: 2, idempotencyKey: crypto.randomUUID() });
    assert.notEqual(start.activityId, resumed.activityId);
    const history = await (await api('activity/' + resumed.activityId)).text();
    assert.doesNotMatch(history, /return a-b/);
    const view = await result(path);
    assert.match(JSON.stringify(view), /return a-b/);
    assert.deepEqual(await result(path), view);
    const foreign = await api(path, undefined, 'foreign');
    assert.equal(foreign.ok, false);
    assert.doesNotMatch(await foreign.text(), /return a-b/);
    assert.deepEqual(actions, ['experiments', 'decision', 'directions', 'continue']);
  } finally {
    await ui.close();
  }
});
