import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { UC04_SCHEMA_VERSION, type TaskState } from '../../../src/persistence/contracts.ts';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { pauseTask } from '../../../src/persistence/task-control.ts';
import { runCli } from '../../../src/persistence/cli.ts';
import { captureWorkspaceBaseline } from '../../../src/persistence/recovery.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { createRecoveryOwner } from '../../../src/runtime/studio-recovery.ts';

const taskId = 'task-1';

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'studio-recovery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repoRoot = join(root, 'repo');
  const storeRoot = join(root, 'store');
  execFileSync('git', ['init', '--initial-branch=fixture', repoRoot], { stdio: 'ignore' });
  execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'baseline'], {
    cwd: repoRoot,
    stdio: 'ignore',
  });
  const state: TaskState = {
    schemaVersion: UC04_SCHEMA_VERSION,
    taskId,
    runId: 'run-1',
    repositoryId: 'repo',
    workspaceId: 'workspace',
    taskType: 'feature',
    stateVersion: 1,
    status: 'running',
    goal: 'SECRET',
    constraints: [],
    acceptanceCriteria: ['SECRET'],
    currentStepIndex: 0,
    plan: [{ id: 'step', title: 'SECRET', description: 'SECRET', status: 'todo' }],
    openRisks: ['SECRET'],
    nextAction: 'SECRET',
    changedFiles: [],
    budgetLedgers: [{ scope: 'task', kind: 'tokens', limit: 100, consumed: 31, reservations: [], configurationId: 'config', version: 1 }],
    workspaceBaseline: await captureWorkspaceBaseline(repoRoot),
  };
  const store = new DurableStore(storeRoot);
  await store.saveCheckpoint(state);
  return { store, state, repoRoot, storeRoot, owner: createRecoveryOwner({ repoRoot, storeRoot }) };
}

test('inspection and compact expose only bounded task facts and leave the version unchanged', async t => {
  const { owner } = await fixture(t);
  const view = await owner({ taskId, action: 'inspect' });
  assert.deepEqual(view.actions, ['pause', 'compact']);
  assert.match(view.summary, /running/);
  assert.match(view.details.join(' '), /task-1.*run-1.*31.*100/);
  const compact = await owner({ taskId, action: 'compact', version: view.version });
  assert.match(compact.details.join(' '), /1 open risk/);
  assert.equal(compact.version, view.version);
  assert.doesNotMatch(JSON.stringify([view, compact]), /SECRET/);
});

test('one pause wins, stale and missing versions cannot resume, and explicit resume preserves task limits', async t => {
  const { owner, store, state } = await fixture(t);
  const { version } = await owner({ taskId, action: 'inspect' });
  const results = await Promise.all([owner({ taskId, action: 'pause', version }), owner({ taskId, action: 'pause', version })]);
  assert.equal(results.filter(result => result.failed).length, 1);
  const paused = await owner({ taskId, action: 'inspect' });
  assert.match(paused.summary, /paused/);
  assert.deepEqual(paused.actions, ['resume', 'compact']);
  assert.equal((await owner({ taskId, action: 'resume', version })).failed, true);
  assert.equal((await owner({ taskId, action: 'resume' })).failed, true);
  assert.equal((await store.loadPauseRecord(taskId))?.active, true);
  const resumed = await owner({ taskId, action: 'resume', version: paused.version });
  assert.match(resumed.summary, /running/);
  assert.match(resumed.details.join(' '), /task-1.*run-1/);
  assert.deepEqual((await store.loadTaskState(taskId))?.budgetLedgers, state.budgetLedgers);
  assert.equal((await store.loadPauseRecord(taskId))?.active, false);
});

test('approval, independent recovery holds and terminal tasks cannot be resumed or paused', async t => {
  const { owner, state, store } = await fixture(t);
  for (const status of ['waiting_approval', 'paused', 'failed', 'completed'] as const) {
    await store.saveTaskState({
      ...state,
      stateVersion: 2,
      status,
      ...(status === 'completed'
        ? {
            plan: state.plan.map(step => ({ ...step, status: 'done' as const, evidenceRefs: ['evidence'] })),
            verification: { status: 'verified' as const, evidenceRefs: ['evidence'], checkedAt: new Date().toISOString() },
          }
        : {}),
    });
    const view = await owner({ taskId, action: 'inspect' });
    assert.deepEqual(view.actions, ['compact']);
    assert.match(view.details.join(' '), /approval|hold|terminal/i);
    assert.equal((await owner({ taskId, version: view.version, action: 'resume' })).failed, true);
    assert.equal((await store.loadTaskState(taskId))?.status, status);
  }
});

test('a newer task journal invalidates prior controls and exhausted limits keep the pause active', async t => {
  const { owner, state, store } = await fixture(t);
  const initial = await owner({ taskId, action: 'inspect' });
  const paused = await owner({ taskId, action: 'pause', version: initial.version });
  await store.saveBudgetJournal({
    schemaVersion: UC04_SCHEMA_VERSION,
    taskId,
    runId: state.runId,
    replanCount: 1,
    updatedAt: new Date().toISOString(),
    ledgers: state.budgetLedgers.map(ledger => ({ ...ledger, consumed: 100, version: 2 })),
  });
  const current = await owner({ taskId, action: 'inspect' });
  assert.notEqual(current.version, paused.version);
  assert.deepEqual(current.actions, ['compact']);
  assert.match(current.details.join(' '), /100 of 100.*limit/);
  assert.equal((await owner({ taskId, action: 'resume', version: paused.version })).failed, true);
  assert.equal((await store.loadPauseRecord(taskId))?.active, true);
});

test('checkpoint-only recovery needs explicit fresh consent and missing or foreign tasks have no controls', async t => {
  const { owner, store } = await fixture(t);
  const initial = await owner({ taskId, action: 'inspect' });
  await rm(join(store.stateDir, taskId + '.json'));
  const snapshot = await owner({ taskId, action: 'inspect' });
  assert.deepEqual(snapshot.actions, ['resume']);
  assert.match(snapshot.summary, /checkpoint/i);
  assert.equal((await owner({ taskId, action: 'resume', version: initial.version })).failed, true);
  assert.equal(await store.loadTaskState(taskId), null);
  const recovered = await owner({ taskId, action: 'resume', version: snapshot.version });
  assert.match(recovered.summary, /running/);
  assert.equal((await store.loadTaskState(taskId))?.runId, 'run-1');
  for (const foreign of ['missing', '../SECRET']) {
    const denied = await owner({ taskId: foreign, action: 'inspect' });
    assert.equal(denied.failed, true);
    assert.deepEqual(denied.actions, []);
    assert.doesNotMatch(JSON.stringify(denied), /SECRET/);
  }
});

test('owner reconciliation that still needs verification reports a hold, never successful resume', async t => {
  const { owner, state, store } = await fixture(t);
  await store.saveCheckpoint({ ...state, stateVersion: 2, plan: state.plan.map(step => ({ ...step, status: 'done', evidenceRefs: ['evidence'] })) });
  const initial = await owner({ taskId, action: 'inspect' });
  const paused = await owner({ taskId, action: 'pause', version: initial.version });
  const held = await owner({ taskId, action: 'resume', version: paused.version });
  assert.equal(held.failed, true);
  assert.match(held.summary, /paused/);
  assert.deepEqual(held.actions, ['compact']);
});

test('the CLI refuses to release a pause added after the Studio inspection', async t => {
  const { owner, store } = await fixture(t);
  const { version } = await owner({ taskId, action: 'inspect' });
  await owner({ taskId, action: 'pause', version });
  const pause = await store.loadPauseRecord(taskId);
  assert.ok(pause?.active);
  for (const expectedPauseRevision of [null, pause.revision - 1]) {
    const result = await runCli(['resume', taskId], store, { expectedPauseRevision });
    assert.equal(result.exitCode, 1);
    assert.deepEqual(await store.loadPauseRecord(taskId), pause);
  }
});

test('Studio rejects foreign and stale tasks and rechecks authority before returning controls', async t => {
  const { owner, store, repoRoot, storeRoot } = await fixture(t);
  const token = 'controlled-token';
  const server = await startWorkspaceUiServer({ repoRoot, storeRoot, standalone: true, port: 0, token });
  t.after(() => server.close());
  const headers = { 'x-operator-token': token, 'content-type': 'application/json' };
  async function start(id: string, action = 'inspect', version?: string) {
    const response = await fetch(new URL('/api/studio', server.url), { method: 'POST', headers, body: JSON.stringify({ workflow: 'UC-04', taskId: id, action, version }) });
    const { activityId } = (await response.json()) as { activityId: string };
    const url = new URL('/api/activity/' + activityId, server.url);
    const events = await (await fetch(url, { headers })).text();
    assert.match(events, /completed|failed/);
    return async () => (await (await fetch(url + '/result', { headers })).json()) as { version: string; actions: string[]; failed?: boolean };
  }
  const result = await start(taskId);
  const { version } = await result();
  await owner({ taskId, action: 'pause', version });
  assert.deepEqual((await result()).actions, ['resume', 'compact']);
  assert.equal((await (await start(taskId, 'resume', version))()).failed, true);
  assert.equal((await store.loadPauseRecord(taskId))?.active, true);
  assert.equal((await (await start('foreign'))()).failed, true);
  await rm(storeRoot, { recursive: true, force: true });
  assert.deepEqual((await result()).actions, []);
});

test('a competing first pause keeps its outstanding attempts when Studio loses the lock race', async t => {
  const { store } = await fixture(t);
  const load = store.loadPauseRecord.bind(store);
  t.mock.method(
    store,
    'loadPauseRecord',
    async () => {
      const observed = await load(taskId);
      await pauseTask(store, { taskId, expectedRevision: 1, operatorRef: 'other', pauseKey: 'other-pause' }, ['in-flight']);
      return observed;
    },
    { times: 1 },
  );
  const result = await runCli(['pause', taskId], store, { expectedPauseRevision: null });
  assert.equal(result.exitCode, 1);
  const latest = await load(taskId);
  assert.equal(latest?.pauseKey, 'other-pause');
  assert.deepEqual(latest?.outstandingAttemptRefs, ['in-flight']);
});
