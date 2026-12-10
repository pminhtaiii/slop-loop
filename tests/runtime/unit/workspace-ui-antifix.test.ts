/** Public workspace HTTP/CLI regression checks for bounded proxy and operator configuration. */
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseWorkspaceUiArgs, startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { captureWorkspaceBaseline } from '../../../src/persistence/recovery.ts';
import { UC04_SCHEMA_VERSION, type TaskState } from '../../../src/persistence/contracts.ts';

const TOKEN = 'controlled-antifix-workspace-token';
async function listen(server: Server): Promise<string> {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return `http://127.0.0.1:${address.port}`;
}
async function close(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
}

test('proxy timeout is finite explicit CLI configuration and rejects invalid startup before host IO', async () => {
  assert.equal(parseWorkspaceUiArgs(['--standalone', '--proxy-timeout-ms', '960000']).proxyTimeoutMs, 960000);
  for (const value of ['0', '-1', 'NaN', 'Infinity', '1.5', '2147483648', '']) {
    assert.throws(() => parseWorkspaceUiArgs(['--standalone', '--proxy-timeout-ms', value]), /INVALID_PROXY_TIMEOUT/u);
  }
  for (const proxyTimeoutMs of [0, -1, NaN, Infinity, 1.5, 2147483648]) {
    await assert.rejects(startWorkspaceUiServer({ hostPath: 'missing-host.json', token: TOKEN, port: 0, proxyTimeoutMs }), /INVALID_PROXY_TIMEOUT/u);
  }
});

test('configured proxy timeout preserves delayed experiment ID/result and bounds silent requests', async () => {
  const upstream = createServer((req, res) => {
    req.resume();
    if (req.url === '/api/experiments') {
      setTimeout(() => res.end(JSON.stringify({ experimentId: 'controlled-slow-run', outcome: 'completed' })), 150);
    }
  });
  const targetUrl = await listen(upstream);
  const ui = await startWorkspaceUiServer({ targetUrl, token: TOKEN, port: 0, proxyTimeoutMs: 1000 });
  const short = await startWorkspaceUiServer({ targetUrl, token: TOKEN, port: 0, proxyTimeoutMs: 80 });
  try {
    const response = await fetch(`${ui.url}/api/experiments`, { method: 'POST', headers: { 'x-operator-token': TOKEN, 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { experimentId: 'controlled-slow-run', outcome: 'completed' });
    const timedOut = await fetch(`${short.url}/api/silent`, { headers: { 'x-operator-token': TOKEN }, signal: AbortSignal.timeout(1500) }).catch(() =>
      assert.fail('CONFIGURED_PROXY_TIMEOUT_WAS_NOT_APPLIED'),
    );
    assert.equal(timedOut.status, 502);
    assert.equal(((await timedOut.json()) as { error: { code: string } }).error.code, 'UPSTREAM_UNREACHABLE');
  } finally {
    await ui.close();
    await short.close();
    await close(upstream);
  }
});

test('workspace transports console length tokens and refuses invalid/short embedded tokens before host IO', async () => {
  for (const length of [300, 512]) {
    const token = 'a'.repeat(length);
    const ui = await startWorkspaceUiServer({ standalone: true, token, port: 0 });
    try {
      assert.equal((await fetch(`${ui.url}/api/catalog`, { headers: { 'x-operator-token': token } })).status, 503);
    } finally {
      await ui.close();
    }
  }
  await assert.rejects(startWorkspaceUiServer({ standalone: true, token: 'a'.repeat(513), port: 0 }), /WORKSPACE_OPERATOR_TOKEN_REQUIRED/u);
  await assert.rejects(startWorkspaceUiServer({ hostPath: 'missing-host.json', token: 'a'.repeat(13), port: 0 }), /EMBEDDED_OPERATOR_TOKEN_TOO_SHORT/u);
});

test('resume recovers checkpoint-only tasks while neither-state-nor-checkpoint remains404', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'workspace-checkpoint-only-'));
  const storeRoot = join(directory, 'store');
  execFileSync('git', ['init', '--initial-branch=fixture', directory], { stdio: 'ignore' });
  execFileSync(
    'git',
    ['-c', 'user.name=Controlled Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'Controlled checkpoint baseline'],
    { cwd: directory, stdio: 'ignore' },
  );
  await writeFile(join(directory, '.git', 'info', 'exclude'), 'store/\n');
  const task: TaskState = {
    schemaVersion: UC04_SCHEMA_VERSION,
    taskId: 'checkpoint-only',
    runId: 'run-1',
    repositoryId: 'repo-1',
    workspaceId: 'workspace-1',
    taskType: 'feature',
    stateVersion: 1,
    goal: 'Recover controlled checkpoint',
    constraints: [],
    acceptanceCriteria: ['Keep state'],
    status: 'running',
    currentStepIndex: 0,
    plan: [{ id: 'step-1', title: 'Inspect', description: 'Inspect fixture', status: 'todo' }],
    openRisks: [],
    nextAction: 'Inspect fixture',
    budgetLedgers: [],
    changedFiles: [],
    workspaceBaseline: await captureWorkspaceBaseline(directory),
  };
  const store = new DurableStore(storeRoot);
  await store.saveCheckpoint(task);
  await rm(join(store.stateDir, `${task.taskId}.json`), { force: true });
  assert.equal(await store.loadTaskState(task.taskId), null);
  assert.ok(await store.loadLatestCheckpoint(task.taskId));
  const ui = await startWorkspaceUiServer({ standalone: true, token: TOKEN, port: 0, repoRoot: directory, storeRoot });
  try {
    const resumed = await fetch(`${ui.url}/api/uc04/tasks/${task.taskId}/resume`, { method: 'POST', headers: { 'x-operator-token': TOKEN, 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(resumed.status, 200);
    assert.ok(await store.loadTaskState(task.taskId), 'successful checkpoint recovery republishes task state');
    const missing = await fetch(`${ui.url}/api/uc04/tasks/missing/resume`, { method: 'POST', headers: { 'x-operator-token': TOKEN, 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(missing.status, 404);
    assert.equal(((await missing.json()) as { error: { code: string } }).error.code, 'TASK_NOT_FOUND');
  } finally {
    await ui.close();
    await rm(directory, { recursive: true, force: true });
  }
});
