import assert from 'node:assert/strict';
import test from 'node:test';
import { investigationFixture } from './task-pr-investigate.fixture.ts';

test('an accepted dispute survives an outage only for identical evidence and grants no write permission', async t => {
  const f = await investigationFixture();
  t.after(f.close);
  f.state.extra = true;
  f.state.pending = false;
  const read = await f.publish();
  async function accept() {
    const current = await read();
    assert.ok(Array.isArray(current.findings));
    assert.equal(current.findings[0].category, 'disputed');
    assert.equal(current.findings[0].disposition, undefined);
    const accepted = await read({ binding: current.findings[0].binding, resolution: 'accept' });
    assert.ok(Array.isArray(accepted.findings));
    assert.equal(accepted.findings[0].disposition, 'accept');
    return accepted;
  }
  async function outage() {
    f.state.unavailable = true;
    await f.advance();
    const held = await read();
    assert.equal(held.status, 'held');
    assert.equal(held.findings, undefined);
    assert.equal(held.proposal, undefined);
    assert.equal(held.repair, undefined);
    f.state.unavailable = false;
  }
  const before = await accept();
  await outage();
  await f.advance();
  const restored = await read();
  assert.deepEqual(restored.findings, before.findings);
  assert.deepEqual(restored.proposal, before.proposal);
  assert.equal(restored.repair, undefined);
  assert.equal(restored.operation, undefined);
  await outage();
  f.state.pending = true;
  await f.advance();
  await accept();
  await outage();
  f.state.comments[0] = 'Revised feedback';
  await f.advance();
  await accept();
  await outage();
  f.state.sha = 'c'.repeat(40);
  await f.advance();
  const changed = await read();
  assert.ok(Array.isArray(changed.findings));
  assert.equal(changed.findings[0].disposition, undefined);
  assert.equal(f.state.writes, 2);
});
