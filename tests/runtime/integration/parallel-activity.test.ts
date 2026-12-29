import assert from 'node:assert/strict';
import test from 'node:test';
import { activityFixture, parallel } from './parallel-activity.fixture.ts';
test('an authenticated owner sees current assignment activity independently of the proposal', async t => {
  const f = await activityFixture();
  t.after(f.close);
  const plan = await f.start();
  assert.equal(plan.status, 'plan-approval');
  const waiting = await f.read();
  assert.match(String(waiting.text), /discount/);
  await f.approve();
  f.emit(parallel);
  const english = await f.read();
  assert.match(String(english.text), /discount/);
  assert.notEqual(english.text, waiting.text);
  assert.doesNotMatch(JSON.stringify(english), /discount-private|CONTROL_KEY|main\.py|executionPlan|include the expiry/i);
  const vi = await f.read('vi');
  assert.match(String(vi.text), /giảm giá/);
  assert.deepEqual(f.calls, ['reproduce', 'investigator', 'coder']);
});

import { setTimeout as delay } from 'node:timers/promises';
import { meter, wording } from './parallel-activity.fixture.ts';
test('trusted transitions prefer current commentary and reserve bounded wording once, never on a read', async t => {
  const m = meter(async () => wording('Retesting sign-in validation'));
  const f = await activityFixture({ wording: m.policy }, 'Fix the login issue in main.py');
  t.after(f.close);
  await f.start();
  assert.equal(m.inputs.length, 0);
  await f.approve();
  f.emit({ ...parallel, commentary: { purpose: 'intention', text: 'Updating sign-in validation and adding tests' } });
  assert.equal((await f.read()).text, 'Updating sign-in validation and adding tests');
  assert.equal(m.reservations.length, 0);
  f.emit({ sequence: 4, rows: [{ role: 'coder', action: 'repair' }] });
  f.emit({ sequence: 5, rows: [{ role: 'coder', action: 'test' }] });
  await delay(120);
  assert.deepEqual(m.inputs, [{ locale: 'en', subject: 'sign-in validation', actions: ['test'] }]);
  assert.deepEqual(m.statuses, ['observed']);
  assert.equal((await f.read()).text, 'Retesting sign-in validation');
  f.emit({ sequence: 5, rows: [{ role: 'coder', action: 'test' }] });
  f.emit({ sequence: 4, rows: [{ role: 'coder', action: 'repair' }] });
  assert.equal((await f.read()).text, 'Retesting sign-in validation');
  f.emit({
    sequence: 6,
    rows: [
      { role: 'standards', action: 'review' },
      { role: 'spec', action: 'review' },
    ],
  });
  await delay(120);
  assert.match(String((await f.read()).text), /Reviewing sign-in validation/);
  assert.equal(m.inputs.length, 1);
  assert.deepEqual(f.calls, ['reproduce', 'investigator', 'coder']);
});

test('wording never delays a repair or replaces current facts with stale, unsafe or ambiguous text', async t => {
  const signalSeen = Promise.withResolvers<AbortSignal>();
  const late = Promise.withResolvers<unknown>();
  const replies: unknown[] = [
    late.promise,
    wording('Successfully fixed discount validation'),
    wording('<img src=bad>'),
    wording('A'.repeat(180)),
    { text: 'Checking discount validation' },
    wording('Checking sign-in validation'),
  ];
  const m = meter(async (_, signal) => {
    signalSeen.resolve(signal);
    if (!replies.length) throw Error('refused');
    return replies.shift();
  }, 20);
  const f = await activityFixture({ wording: m.policy });
  t.after(f.close);
  await f.start();
  await f.approve();
  const testRows = [{ role: 'coder', action: 'test' }] as const;
  f.emit({ sequence: 3, rows: testRows });
  const signal = await signalSeen.promise;
  f.emit({ sequence: 4, rows: [{ role: 'merger', action: 'failed', evidence: 'conflict' }] });
  const failed = await f.read();
  assert.match(String(failed.text), /Check failed/);
  await delay(500);
  assert.equal(signal.aborted, true);
  late.resolve(wording('Checking discount validation'));
  assert.deepEqual(await f.read(), failed);
  assert.equal(m.statuses[0], 'uncertain');
  for (let sequence = 5; sequence <= 10; sequence++) {
    const event = { sequence, rows: sequence % 2 === 1 ? testRows : ([{ role: 'coder', action: 'repair' }] as const) };
    f.emit(event);
    await delay(100);
    assert.equal((await f.read()).text, (sequence % 2 === 1 ? 'Testing' : 'Correcting') + ' discount validation');
  }
  assert.equal(m.inputs.length, 7);
  f.emit({ sequence: 11, rows: [{ role: 'coder', action: 'repair' }] });
  await delay(100);
  assert.equal(m.inputs.length, 7, 'repeating the same visible transition cannot bill again');
  assert.deepEqual(f.calls, ['reproduce', 'investigator', 'coder']);
});

test('bilingual approved subjects work outside common topics and wording stays off without policy', async t => {
  const m = meter(async () => wording('Updating timezone normalization'));
  const f = await activityFixture({ wording: { ...m.policy, enabled: false }, subject: () => ({ en: 'timezone normalization', vi: 'chuẩn hóa múi giờ' }) }, 'Repair the DST bug');
  t.after(f.close);
  await f.start();
  assert.match(String((await f.read()).text), /timezone normalization/);
  await f.approve();
  f.emit({ sequence: 3, rows: [{ role: 'coder', action: 'repair' }], commentary: { text: 'changed private.key', purpose: 'intention' } });
  await delay(100);
  assert.match(String((await f.read('vi')).text), /chuẩn hóa múi giờ/);
  assert.equal(m.inputs.length, 0);
  assert.equal(m.reservations.length, 0);
});
