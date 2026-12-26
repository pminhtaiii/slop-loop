import assert from 'node:assert/strict';
import { test } from 'node:test';
import { verificationFixture } from './task-verify.fixture.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';

test('a proven unrelated baseline failure permits one task commit containing only the saved repair', async t => {
  const f = await verificationFixture();
  t.after(f.close);
  f.save('a.py', 'developer');
  const key = await f.start();
  const before = f.state();
  const result = await f.post('/progress', key);
  assert.deepEqual(f.events, ['reproduce', 'repair', 'candidate', 'compare']);
  assert.ok(isObj(result.verification));
  assert.equal(result.verification.status, 'committed');
  assert.deepEqual(result.verification.unrelated, ['legacy']);
  assert.equal(result.verification.passed, 2);
  assert.equal(result.verification.failed, 1);
  const refs = 'refs/studio/' + key.taskId + '/';
  const parent = f.git('rev-parse', refs + 'baseline');
  const commit = f.git('rev-parse', refs + 'feature');
  assert.equal(f.git('rev-list', '--parents', '-1', commit), commit + ' ' + parent);
  assert.equal(f.git('diff', '--name-only', parent, commit), 'main.py');
  assert.equal(f.git('show', commit + ':main.py'), 'return count + 1');
  assert.equal(f.git('show', commit + ':a.py'), 'developer');
  assert.doesNotMatch(f.git('for-each-ref', 'refs/heads', 'refs/tags'), /studio/);
  assert.deepEqual(f.state(), before);
});

test('an in-scope regression gets one authorized retry then full checks against the same saved baseline', async t => {
  const f = await verificationFixture();
  t.after(f.close);
  let retries = 0;
  const original = f.verification.check;
  f.verification.check = async request => {
    if (request.phase === 'candidate' && request.files['main.py'] === 'fixed again') {
      return { identity: request.identity, recipe: request.recipe, passed: ['count', 'legacy', 'other'], failed: [], stable: true };
    }
    if (request.phase === 'compare') return { identity: request.identity, recipe: request.recipe, passed: ['legacy', 'other'], failed: [{ test: 'count', cause: 'off-by-one' }], stable: true };
    return original(request);
  };
  f.verification.repair = async (_input, failures) => {
    assert.deepEqual(failures, ['legacy']);
    retries++;
    return async ({ events }) => events.batch({ 'main.py': 'fixed again' });
  };
  const key = await f.start();
  const result = await f.post('/progress', key);
  assert.equal(retries, 1);
  assert.ok(isObj(result.verification));
  assert.equal(result.verification.status, 'committed');
  assert.equal(f.git('show', 'refs/studio/' + key.taskId + '/feature:main.py'), 'fixed again');
});

test('ambiguous results, changed causes, failed mandatory checks and unsupported execution hold the candidate', async t => {
  const f = await verificationFixture();
  t.after(f.close);
  const original = f.verification.check;
  const selection = (await f.post('', {})).selection;
  for (const reason of ['missing', 'timeout', 'flaky', 'empty', 'mandatory', 'required', 'changed', 'mismatch', 'prerequisite', 'unreleased']) {
    Object.assign(f.policy.checks[0] ?? {}, { mandatory: reason === 'required' });
    f.policy.allowUnrelated = reason !== 'mandatory';
    Object.assign(f.verification, { released: reason !== 'unreleased' });
    f.verification.check = async request => {
      const value = await original(request);
      if (!isObj(value)) throw Error('bad fixture');
      if (reason === 'missing') return undefined;
      if (reason === 'timeout') return { status: 'timeout' };
      if (reason === 'flaky') return { ...value, stable: false };
      if (reason === 'empty') return { ...value, passed: [], failed: [] };
      if (reason === 'prerequisite') return { ...value, failed: [{ test: 'outside', cause: 'setup' }] };
      if (request.phase === 'compare' && reason === 'changed') return { ...value, failed: [{ test: 'legacy', cause: 'new' }] };
      if (request.phase === 'compare' && reason === 'mismatch') return { ...value, recipe: { ...request.recipe, environment: 'other' } };
      return value;
    };
    const { taskId } = await f.post('/task', { selection, requestId: reason });
    assert.ok(typeof taskId === 'string');
    const response = await f.post('/progress', { selection, taskId });
    assert.equal(response.status, 'held', reason);
    if (reason === 'prerequisite') assert.equal(response.reason, 'prerequisite');
    assert.equal(f.git('for-each-ref', 'refs/studio/' + taskId + '/feature'), '', reason);
  }
});

import { unlinkSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
test('disguised authorization requires an exact decision and interrupted commit acknowledgement reconciles once', async t => {
  const f = await verificationFixture('return current_user.is_admin or team.can_read');
  t.after(f.close);
  const key = await f.start();
  const { verification } = await f.post('/progress', key);
  assert.ok(isObj(verification));
  assert.equal(verification.status, 'approval');
  const { binding } = verification;
  assert.equal(typeof binding, 'string');
  const ref = 'refs/studio/' + key.taskId + '/feature';
  assert.equal(f.git('for-each-ref', ref), '');
  assert.equal((await f.post('/verify', { ...key, decision: 'approve', binding: 'other' })).status, 'held');
  f.policy.id = 'changed';
  assert.equal((await f.post('/verify', { ...key, decision: 'approve', binding })).status, 'held');
  assert.equal(f.git('for-each-ref', ref), '');
  f.policy.id = 'local-v1';
  const approved = await f.post('/verify', { ...key, decision: 'approve', binding });
  assert.equal(approved.status, 'committed');
  const commit = f.git('rev-parse', ref);
  const file = join(f.directory, 'tasks', key.taskId, 'verified.json');
  const expected = readFileSync(file);
  unlinkSync(file);
  assert.equal((await f.post('/verify', key)).status, 'committed');
  assert.deepEqual(readFileSync(file), expected);
  assert.equal((await f.post('/verify', key)).status, 'committed');
  assert.equal(f.git('rev-parse', ref), commit);
});

test('ordinary candidate variable and unchanged pytest imports do not trigger a human prompt', async t => {
  const f = await verificationFixture('import pytest\ncandidate = count + 1');
  t.after(f.close);
  f.save('main.py', 'import pytest\ncandidate = count');
  const check = f.verification.check;
  f.verification.check = async request => check({ ...request, files: { 'main.py': 'initial' } });
  const key = await f.start();
  const { verification } = await f.post('/progress', key);
  assert.ok(isObj(verification));
  assert.equal(verification.status, 'committed');
});

test('sensitive behavior, unresolved risk and rejected approvals never auto-commit', async t => {
  const f = await verificationFixture();
  t.after(f.close);
  const { selection } = await f.post('', {});
  const admit = f.host.admit;
  for (const text of ['login(user)', 'charge_invoice(order)', 'alembic.upgrade()', 'read_secret()', 'ci.run_build()', 'ruff.config()', 'protect_branch()', 'unknown']) {
    Object.assign(f.host, {
      async admit(taskId: string, projectId: string) {
        const run = await admit(taskId, projectId);
        if (!run) throw Error('fixture unavailable');
        run.run = async ({ events }) => events.batch({ 'main.py': text });
        return run;
      },
    });
    f.verification.assess = () => (text === 'unknown' ? 'unknown' : 'ordinary');
    const { taskId } = await f.post('/task', { selection, requestId: crypto.randomUUID() });
    const key = { selection, taskId };
    assert.ok(typeof taskId === 'string');
    const { verification } = await f.post('/progress', key);
    assert.ok(isObj(verification));
    assert.equal(verification.status, 'approval', text);
    if (text === 'unknown') {
      const { binding } = verification;
      assert.equal((await f.post('/verify', { ...key, decision: 'reject', binding })).status, 'rejected');
      assert.equal((await f.post('/verify', { ...key, decision: 'approve', binding })).status, 'rejected');
    }
    assert.equal(f.git('for-each-ref', 'refs/studio/' + taskId + '/feature'), '');
  }
});

test('secret input and a foreign feature ref block commitment', async t => {
  const f = await verificationFixture();
  t.after(f.close);
  const key = await f.start();
  const ref = 'refs/studio/' + key.taskId + '/feature';
  const prior = f.git('rev-parse', 'HEAD');
  f.git('update-ref', ref, prior);
  assert.equal((await f.post('/progress', key)).status, 'held');
  assert.equal(f.git('rev-parse', ref), prior);
  const secret = await verificationFixture("password='SYNTHETIC_EXCLUDED'");
  t.after(secret.close);
  const request = await secret.start();
  assert.equal((await secret.post('/progress', request)).status, 'held');
  assert.equal(secret.git('for-each-ref', 'refs/studio/' + request.taskId + '/feature'), '');
});

test('late progress polls cannot compete with the approval writer or redisplay an actionable decision', async t => {
  const f = await verificationFixture('login(user)');
  t.after(f.close);
  const key = await f.start();
  const { verification } = await f.post('/progress', key);
  assert.ok(isObj(verification));
  const { binding } = verification;
  const watch = () => f.post('/verify', { ...key, watch: true });
  const polls = [watch(), watch(), watch()];
  await new Promise(resolve => setTimeout(resolve, 250));
  const approval = await f.post('/verify', { ...key, decision: 'approve', binding });
  assert.equal(approval.status, 'committed');
  for (const result of await Promise.all(polls)) assert.deepEqual(result, { status: 'finished' });
});

test('resuming a verified workflow uses its prior reproduction and never repeats a completed runner step', async t => {
  const f = await verificationFixture();
  t.after(f.close);
  const initial = f.host.admit;
  const state = { next: 'edit', approval: null, evidence: ['target'], budgets: [{ name: 'tokens', limit: 20, consumed: 4, reserved: 0 }] };
  const resumed = {
    state: () => state,
    authorize: () => true,
    scope: ['main.py'],
    async run({ events }: Parameters<TaskRun['run']>[0]) {
      await events.batch({ 'main.py': 'fixed' });
    },
  };
  Object.assign(f.host, {
    async admit(task: string, project: string) {
      const run = await initial(task, project);
      if (!run) throw Error('no admission');
      return {
        ...run,
        state: () => state,
        async run({ events }: Parameters<TaskRun['run']>[0]) {
          await events.batch({ 'main.py': 'draft' });
          throw Error('interrupted');
        },
      };
    },
    async resume() {
      return resumed;
    },
  });
  const key = await f.start();
  assert.equal((await f.post('/progress', key)).status, 'held');
  const recovery = await f.post('/recover', key);
  assert.equal(recovery.status, 'recovered');
  const result = await f.post('/resume', { ...key, revision: recovery.revision });
  assert.ok(isObj(result.verification));
  assert.equal(result.verification.status, 'committed');
  assert.equal(f.events.filter(e => e === 'reproduce').length, 1);
});
import type { TaskRun } from '../../../src/runtime/task-host.ts';
