import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pipelineFixture } from './task-pipeline.fixture.ts';
import { isExistingTestPath } from '../../../src/runtime/real-tier-patch-receiver.ts';

test('the shared existing-test guard includes nested suites and JS assertions', () => {
  for (const path of ['__tests__/case.py', 'lib/__tests__/other.py', 'widget.test.js', 'src/widget.test.ts']) assert.equal(isExistingTestPath(path), true);
  assert.equal(isExistingTestPath('src/widget.ts'), false);
});

test('a different Studio process can resume the saved pre-check handoff once', async t => {
  const f = await pipelineFixture();
  t.after(f.close);
  const before = f.state();
  const child = new URL(import.meta.url.endsWith('.ts') ? './task-handoff-host.ts' : './task-handoff-host.js', import.meta.url);
  const output = execFileSync(process.execPath, [fileURLToPath(child), f.directory, f.root], { encoding: 'utf8', windowsHide: true });
  const { taskId, pid } = JSON.parse(output.trim());
  assert.notEqual(pid, process.pid);
  const folder = join(f.directory, 'tasks', taskId);
  assert.equal(JSON.parse(readFileSync(join(folder, 'run.json'), 'utf8')).pid, pid);
  assert.equal(JSON.parse(readFileSync(join(folder, '3.saved.json'), 'utf8')).event, 'handoff');
  const target = { selection: await f.restart(), taskId };
  const info = await f.post('/recover', target);
  assert.equal(info.status, 'recovered');
  assert.deepEqual(f.calls, []);
  const resume = { ...target, revision: info.revision };
  assert.equal((await f.post('/resume', resume)).verification?.status, 'approval');
  assert.equal((await f.post('/resume', resume)).status, 'held');
  assert.deepEqual(f.calls, ['candidate']);
  assert.deepEqual(f.state(), before);
});

test('a recovered unstarted task uses the saved files with a fixed agent', async t => {
  const f = await pipelineFixture();
  t.after(f.close);
  const { taskId, instruction } = await f.start();
  const selection = await f.restart();
  f.git('rm', '-f', 'main.py', 'a.py', 'b.py');
  const info = await f.post('/recover', { selection, taskId });
  assert.equal(typeof info.receipt, 'string');
  const resolve = f.repairOwners.resolve.bind(f.repairOwners);
  f.repairOwners.resolve = identity => {
    const owner = resolve(identity);
    assert.ok(owner);
    return {
      ...owner,
      async admit(request) {
        const plan = await owner.admit(request);
        assert.ok(plan);
        return {
          ...plan,
          async turn(files) {
            const turn = await plan.turn(files);
            assert.ok(turn?.generation.agentFor);
            return { input: turn.input, generation: { agent: turn.generation.agentFor(turn.input) } };
          },
        };
      },
    };
  };
  const result = await f.post('/progress', { selection, taskId, instruction, receipt: info.receipt });
  assert.equal(result.verification?.status, 'approval');
  assert.deepEqual(f.calls, ['reproduce', 'coder', 'grant', 'candidate']);
});

test('discard only removes the current isolated repair after confirmation', async t => {
  const f = await pipelineFixture();
  t.after(f.close);
  const before = f.state();
  const request = await f.start();
  assert.equal((await f.post('/progress', request)).verification?.status, 'approval');
  const target = { taskId: request.taskId, selection: request.selection };
  const active = await f.post('/retire', target);
  assert.equal(active.status, 'active');
  assert.equal(typeof active.revision, 'string');
  assert.equal((await f.post('/retire', { ...target, discard: 'stale' })).status, 'held');
  assert.equal((await f.post('/retire', { ...target, discard: active.revision })).status, 'retired');
  assert.equal(f.git('for-each-ref', 'refs/studio/' + request.taskId + '/'), '');
  assert.deepEqual(f.state(), before);
});

test('revocation during handoff consumption prevents candidate dispatch and replay', async t => {
  const f = await pipelineFixture();
  t.after(f.close);
  const resolve = f.repairOwners.resolve.bind(f.repairOwners);
  f.repairOwners.resolve = identity => {
    const owner = resolve(identity);
    assert.ok(owner);
    const marker = join(f.directory, 'tasks', identity.taskId, 'checks-started');
    return {
      ...owner,
      verification: {
        ...owner.verification,
        permitted: (_, action) => action !== 'candidate' || !existsSync(marker),
      },
    };
  };
  const request = await f.start();
  assert.equal((await f.post('/progress', request)).status, 'held');
  assert.ok(existsSync(join(f.directory, 'tasks', request.taskId, 'checks-started')));
  const target = { selection: await f.restart(), taskId: request.taskId };
  assert.equal((await f.post('/recover', target)).status, 'held');
  assert.deepEqual(f.calls, ['reproduce', 'coder', 'grant']);
});

test('an isolated runner timeout preserves the edit and cannot be replayed', async t => {
  const f = await pipelineFixture();
  t.after(f.close);
  const resolve = f.repairOwners.resolve.bind(f.repairOwners);
  f.repairOwners.resolve = identity => {
    const owner = resolve(identity);
    assert.ok(owner);
    const runner = owner.verification;
    return {
      ...owner,
      verification: {
        ...runner,
        policy: { ...runner.policy, timeoutMs: 100 },
        async check(request) {
          if (request.phase !== 'candidate') return runner.check(request);
          f.calls.push('pending');
          return new Promise(() => undefined);
        },
      },
    };
  };
  const request = await f.start();
  const result = await f.post('/progress', request);
  assert.equal(result.reason, 'runner-unavailable');
  const target = { selection: await f.restart(), taskId: request.taskId };
  const info = await f.post('/recover', target);
  assert.equal(info.status, 'held');
  assert.equal((await f.post('/resume', { ...target, revision: info.revision })).status, 'held');
  assert.deepEqual(f.calls, ['reproduce', 'coder', 'grant', 'pending']);
  assert.equal(f.git('show', 'refs/studio/' + request.taskId + '/checkpoint:main.py'), 'fixed');
});
