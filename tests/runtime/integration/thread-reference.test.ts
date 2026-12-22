import { referenceFixture, followup } from './thread-reference-fixture.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { repairFixture, high } from './studio-auto-repair-fixture.ts';
import { clear } from './studio-auto-fixture.ts';
import { token } from './studio-intake-fixture.ts';

async function result(res: Response) {
  assert.ok(res.ok, String(res.status));
  return ((await res.json()) as { result: Record<string, unknown> }).result;
}
test('Rejected references leave no status or claim and a corrected submission starts once', async () => {
  const { ui, policy, first, options, starts, request } = await repairFixture();
  try {
    const post = (body: unknown, caller = '') =>
      fetch(ui.url + '/api/conversations/intake', {
        method: 'POST',
        headers: { 'x-operator-token': token, 'content-type': 'application/json', 'x-studio-thread': '1', 'x-studio-caller': caller },
        body: JSON.stringify(body),
      });
    const submit = (text: string) => ({ text, selection: first, version: 1, mode: 'auto', idempotencyKey: crypto.randomUUID() });
    policy.decision = clear;
    const { activityId, sessionId } = await result(await post(submit('Why does subtraction fail? Five minus three gives eight instead of two.')));
    assert.match(await (await request('activity/' + activityId)).text(), /answered/);
    const { turnId, sessionVersion: version } = await result(await request('conversations/questions/' + sessionId));
    const reference = { activityId, sessionId, turnId, version };
    const fix = { ...submit('Okay, fix it'), reference };
    policy.decision = high;
    options.extract = async () => ({ goal: 'fix it', observedBehavior: 'Five minus three gives eight', expectedBehavior: 'two' });
    for (const [caller, ref] of [
      ['foreign', reference],
      ['', { ...reference, sessionId: 'unknown' }],
      ['', { ...reference, turnId: 'stale' }],
    ] as const) {
      assert.equal((await post({ ...fix, reference: ref }, caller)).status, 409);
      assert.equal((await post({ idempotencyKey: fix.idempotencyKey, action: 'status' }, caller)).status, 404);
    }
    assert.equal(starts.length, 0);
    assert.equal((await result(await post(fix))).state, 'started');
    assert.equal((await result(await post(fix))).state, 'started');
    assert.equal(starts.length, 1);
  } finally {
    await ui.close();
  }
});
test('Only the latest admitted question can supply the repair facts', async () => {
  const { ui, api, starts } = await referenceFixture();
  try {
    const { result: targets } = (await (await api('conversations/targets')).json()) as { result: { selection: string }[] };
    const submit = (text: string) => ({ text, selection: targets[0]?.selection, version: 1, mode: 'auto', idempotencyKey: crypto.randomUUID() });
    const reference = async (response: Response) => {
      const { activityId, sessionId } = await result(response);
      assert.match(await (await api('activity/' + activityId)).text(), /answered/);
      const { turnId, sessionVersion: version } = await result(await api('conversations/questions/' + sessionId));
      return { activityId, sessionId, version, turnId };
    };
    const first = await reference(await api('conversations/intake', submit('Why does doubling fail?')));
    const latest = await reference(
      await api('conversations/questions/' + first.sessionId + '/tasks/task/turns', {
        question: followup,
        expectedSessionVersion: first.version,
        expectedTurnId: first.turnId,
        idempotencyKey: crypto.randomUUID(),
      }),
    );
    assert.equal(latest.turnId, 'turn2');
    const fix = submit('Okay, fix it');
    assert.equal((await api('conversations/intake', { ...fix, reference: first })).status, 409);
    assert.equal(starts.length, 0);
    assert.equal((await result(await api('conversations/intake', { ...fix, reference: latest }))).state, 'started');
    assert.equal(starts.length, 1);
  } finally {
    await ui.close();
  }
});
