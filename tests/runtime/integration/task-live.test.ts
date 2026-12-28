import assert from 'node:assert/strict';
import test from 'node:test';
import { liveFixture } from './task-live.fixture.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { digest } from '../../../src/runtime/task-state.ts';
import { coderPlan } from '../../../src/runtime/task-live-coder.ts';
import type { Scope } from '../../../src/runtime/task-live-config.ts';
import { liveOwners } from '../../../src/runtime/task-live.ts';

test('the configured owner reproduces, fixes and checks a captured file before both independent reviews', async t => {
  const f = await liveFixture();
  t.after(f.close);
  const before = f.state();
  const result = await f.run();
  assert.equal(result.verification?.status, 'approval');
  assert.deepEqual(f.events, ['reproduce', 'coder', 'candidate', 'standards', 'spec']);
  assert.deepEqual(f.state(), before);
  assert.equal(f.prompts.length, 3);
  assert.deepEqual(
    f.ledger(),
    ['coder', 'standards', 'spec'].map(role => ({ role, status: 'observed', input: 100, output: 15 })),
  );
  for (const prompt of f.prompts.slice(1)) assert.match(prompt, /\+fixed/);
  assert.doesNotMatch(JSON.stringify([result, f.prompts]), /excluded|CONTROL_KEY/);
  await f.restart();
  assert.equal((await f.run()).status, 'held');
  assert.deepEqual(f.events, ['reproduce', 'coder', 'candidate', 'standards', 'spec', 'reproduce']);
  assert.equal(f.ledger().length, 3);
  assert.deepEqual(f.state(), before);
});

test('a fresh owner cannot issue a thirteenth request after twelve uncertain calls across tasks', async t => {
  const base = mkdtempSync(join(tmpdir(), 'studio-budget-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const scope: Scope = {
    root: base,
    source: 'main.py',
    test: 'test_main.py',
    tree: 'a'.repeat(40),
    reads: [],
    instruction: 'Repair the captured line',
    model: 'openai/gpt-oss-120b',
    image: 'sha256:' + 'a'.repeat(64),
    approved: true,
    freeOnly: true,
    calls: 12,
  };
  let calls = 0;
  for (let i = 0; i < 13; i++) {
    const id = { taskId: digest(i), tree: scope.tree, projectId: digest(base), owner: digest('owner'), binding: digest([i]) };
    const plan = coderPlan({ id, scope, config: join(base, 'grant'), approval: digest(scope), current: () => true }, 'CONTROL_KEY', async () => {
      calls++;
      throw Error('lost response');
    });
    const turn = await plan.turn({ 'main.py': 'broken\n', 'test_main.py': 'assert True\n' });
    if (i === 12) assert.equal(turn, undefined);
    else {
      assert.ok(turn?.generation.agent);
      assert.equal((await turn.generation.agent.turn(turn.input)).outcome, 'unavailable');
    }
  }
  assert.equal(calls, 12);
});

test('a different instruction cannot activate the configured project grant', async t => {
  assert.equal(liveOwners('unused', { GROQ_API_KEY: 'CONTROL_KEY' }), undefined);
  assert.equal(liveOwners('unused', { STUDIO_LIVE_REVIEW: 'unused' }), undefined);
  const f = await liveFixture();
  t.after(f.close);
  assert.equal((await f.run('Perform another repair')).status, 'denied');
  assert.deepEqual(f.events, []);
});

for (const mode of ['blocked', 'failed', 'malformed', 'limited', 'uncertain', 'refused'] as const) {
  test('holds without delivery for ' + mode, async t => {
    const f = await liveFixture(mode);
    t.after(f.close);
    const before = f.state();
    const result = await f.run();
    if (mode === 'blocked') {
      assert.equal(result.verification?.status, 'changes');
      assert.match(JSON.stringify(result), /Removed API/);
    } else assert.equal(result.status, 'held');
    assert.deepEqual(f.state(), before);
    const calls = mode === 'blocked' ? 3 : mode === 'limited' || mode === 'malformed' ? 2 : 1;
    assert.equal(f.prompts.length, calls);
    assert.equal(f.ledger().length, calls);
    if (mode === 'uncertain' || mode === 'refused') assert.deepEqual(f.ledger(), [{ role: 'coder', status: mode, input: null, output: null }]);
  });
}
