import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { computeCanonicalSha256 as hash, computeCheckSetDigest, validateTaskState } from '../../../src/contracts/foundation/uc03.ts';
import { createDurableReviewEvidenceStore } from '../../../src/persistence/adapters/review-evidence-store.ts';
import { currentPlanBindingDigest } from '../../../src/uc03/graph-patch-ancestry.ts';
import { createReviewHost } from '../../../src/runtime/studio-review-host.ts';
import { inspectReview } from '../../../src/runtime/studio-review.ts';
import { startWorkspaceUiServer, parseWorkspaceUiArgs } from '../../../src/cli/workspace-ui.ts';
import { createTestTaskState, createTestReviewObservationFixtureV02 } from '../support/uc03/state-fixtures.ts';

async function fixture(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'studio-review-host-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const state = createTestTaskState({
    node: 'Deliver',
    outcome: 'COMPLETED',
    stateVersion: 3,
    latestReviewRef: 'review-001',
    reviewRefs: ['review-001'],
    plan: {
      diagnosis: 'Bug',
      strategy: 'Fix bug',
      suspectedCauseLocations: ['src/calculator.py'],
      scopedChanges: ['src/calculator.py'],
      planVersion: 1,
      strategyDigest: hash('strategy'),
      baselineRef: 'baseline',
      checkSetDigest: computeCheckSetDigest(createTestTaskState().taskContext?.requiredChecks ?? []),
      decisionRef: 'dec-plan-001',
      evidenceRefs: ['baseline'],
    },
  });
  assert.ok(validateTaskState(state).ok, JSON.stringify(validateTaskState(state)));
  const task = state.taskContext;
  assert.ok(task);
  const base = createTestReviewObservationFixtureV02({
    taskId: state.taskId,
    runId: state.runId,
    workspaceId: state.workspaceId,
    repositoryId: state.repositoryId,
    baseRevisionDigest: task.initialRevisionDigest,
    headRevisionDigest: state.repositoryRevisionDigest,
    taskStateVersion: 2,
    planBindingDigest: currentPlanBindingDigest(task, state),
  });
  const binding = {
    ...base.observation.binding,
    criteriaDigest: hash({ acceptanceCriteria: task.acceptanceCriteria, constraints: task.constraints }),
    checkSetDigest: computeCheckSetDigest(task.requiredChecks),
  };
  assert.ok(base.observation.result);
  const observation = { ...base.observation, binding, result: { ...base.observation.result, checkSetDigest: binding.checkSetDigest } };
  const store = createDurableReviewEvidenceStore(root);
  const persisted = await store.persistObservation({ observation, observationDigest: hash(observation), expectedAuthority: observation.authority, idempotencyKey: 'studio-host-test' });
  assert.equal(persisted.outcome, 'acknowledged');
  const dir = join(root, 'claims', state.taskId, 'v02');
  await mkdir(dir, { recursive: true });
  const control = {
    controlVersion: 2,
    epoch: 1,
    mode: 'runnable',
    holdRef: null,
    holdEventDigest: null,
    activeClaimId: null,
    activeAuthorityRef: { policyId: 'policy', policyVersion: '1', configId: task.configId, configVersion: task.configVersion, issuerKeyRef: 'operator', decisionAuthorityGeneration: 3 },
  };
  await writeFile(join(dir, 'task.json'), JSON.stringify(state));
  await writeFile(join(dir, 'control.json'), JSON.stringify(control));
  return { root, dir, state, control, observation, host: createReviewHost({ storeRoot: root }) };
}

test('durable completed owner exposes an acknowledged observation without modifying domain records', async t => {
  const f = await fixture(t);
  const before = await readFile(join(f.dir, 'task.json'), 'utf8');
  const selected = await f.host.current(f.state.taskId);
  assert.ok(selected);
  assert.deepEqual(selected.authorizedRefs, ['evidence-1']);
  assert.equal((await inspectReview(f.host, selected)).summary, 'Review accepted');
  assert.equal(await readFile(join(f.dir, 'task.json'), 'utf8'), before);
  assert.equal((await inspectReview(f.host, { ...selected, version: 'old' })).failed, true);
  assert.equal((await readdir(join(f.root, 'review-evidence', 'records'))).length, 1);
});

test('missing owner creates no store and does not expose orphan observations', async t => {
  const root = await mkdtemp(join(tmpdir(), 'studio-review-missing-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal(await createReviewHost({ storeRoot: root }).current('missing'), null);
  assert.deepEqual(await readdir(root), []);
  const f = await fixture(t);
  await rm(join(f.dir, 'task.json'));
  assert.equal(await f.host.current(f.state.taskId), null);
});

test('held authority, changed generation and unverified owner states withhold review', async t => {
  const f = await fixture(t);
  for (const control of [
    { ...f.control, mode: 'paused' },
    { ...f.control, epoch: 2 },
    { ...f.control, activeAuthorityRef: { ...f.control.activeAuthorityRef, decisionAuthorityGeneration: 4 } },
  ]) {
    await writeFile(join(f.dir, 'control.json'), JSON.stringify(control));
    assert.equal(await f.host.current(f.state.taskId), null);
  }
  await writeFile(join(f.dir, 'control.json'), JSON.stringify(f.control));
  for (const state of [
    { ...f.state, outcome: 'IMPLEMENTED_UNVERIFIED' },
    { ...f.state, stateVersion: 4 },
    { ...f.state, latestReviewRef: 'other' },
  ]) {
    await writeFile(join(f.dir, 'task.json'), JSON.stringify(state));
    assert.equal(await f.host.current(f.state.taskId), null);
  }
});

test('a receipt with a wrong record identity or digest never becomes accepted evidence', async t => {
  const f = await fixture(t);
  const [name] = await readdir(join(f.root, 'review-evidence', 'records'));
  assert.ok(name);
  const path = join(f.root, 'review-evidence', 'records', name);
  const wrongPath = join(f.root, 'review-evidence', 'records', hash('other').replace(':', '_') + '.json');
  await rename(path, wrongPath);
  assert.equal(await f.host.current(f.state.taskId), null);
  await rename(wrongPath, path);
  const record = JSON.parse(await readFile(path, 'utf8'));
  record.ack.observationDigest = hash('tampered');
  await writeFile(path, JSON.stringify(record));
  assert.equal(await f.host.current(f.state.taskId), null);
});

test('persisted findings without the admitted source registry cannot grant evidence access', async t => {
  const f = await fixture(t);
  const records = join(f.root, 'review-evidence', 'records');
  for (const name of await readdir(records)) await rm(join(records, name));
  const observation = {
    ...f.observation,
    status: 'findings' as const,
    reasonCode: 'FINDINGS' as const,
    result: {
      ...f.observation.result,
      status: 'findings' as const,
      findings: [{ file: 'src/calculator.py', line: 1, side: 'new' as const, severity: 'warning' as const, message: 'Check this line', evidenceRef: 'source-current' }],
    },
  };
  const stored = await createDurableReviewEvidenceStore(f.root).persistObservation({
    observation,
    observationDigest: hash(observation),
    expectedAuthority: observation.authority,
    idempotencyKey: 'findings-without-registry',
  });
  assert.equal(stored.outcome, 'acknowledged');
  assert.equal(await f.host.current(f.state.taskId), null);
  const { outcome: _outcome, ...repair } = f.state;
  void _outcome;
  await writeFile(join(f.dir, 'task.json'), JSON.stringify({ ...repair, node: 'Repair' }));
  assert.equal(await f.host.current(f.state.taskId), null);
});

test('a persisted failed review cannot turn an incomplete task into a verified result', async t => {
  const f = await fixture(t);
  const records = join(f.root, 'review-evidence', 'records');
  for (const name of await readdir(records)) await rm(join(records, name));
  const observation = { ...f.observation, status: 'invalid' as const, reasonCode: 'MODEL_OUTPUT_INVALID' as const, result: { ...f.observation.result, status: 'invalid' as const } };
  const stored = await createDurableReviewEvidenceStore(f.root).persistObservation({
    observation,
    observationDigest: hash(observation),
    expectedAuthority: observation.authority,
    idempotencyKey: 'failed-without-verification',
  });
  assert.equal(stored.outcome, 'acknowledged');
  assert.equal(await f.host.current(f.state.taskId), null);
  await writeFile(join(f.dir, 'task.json'), JSON.stringify({ ...f.state, outcome: 'IMPLEMENTED_UNVERIFIED' }));
  assert.equal(await f.host.current(f.state.taskId), null);
});

test('a nonregular control head cannot authorize review inspection', async t => {
  const f = await fixture(t);
  const controlPath = join(f.dir, 'control.json');
  await rm(controlPath);
  await mkdir(controlPath);
  assert.equal(await f.host.current(f.state.taskId), null);
});

test('a redirected control head cannot authorize review inspection', async t => {
  const f = await fixture(t);
  const controlPath = join(f.dir, 'control.json');
  await rm(controlPath, { recursive: true });
  const target = join(f.root, 'other-control.json');
  await writeFile(target, JSON.stringify(f.control));
  try {
    await symlink(target, controlPath, 'file');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
    t.skip('This Windows account cannot create file symlinks.');
    return;
  }
  assert.equal(await f.host.current(f.state.taskId), null);
});

test('Studio HTTP uses the durable fallback, requires authentication and refuses a stale selection', async t => {
  const f = await fixture(t);
  const selection = await f.host.current(f.state.taskId);
  assert.ok(selection);
  const token = 'controlled-studio-token';
  const app = await startWorkspaceUiServer({ port: 0, standalone: true, token, storeRoot: f.root });
  t.after(() => app.close());
  const headers = { 'content-type': 'application/json', 'x-operator-token': token };
  const body = JSON.stringify({ workflow: 'UC-06', action: 'review', taskId: selection.taskId, version: selection.version });
  assert.equal((await fetch(app.url + '/api/studio', { method: 'POST', body, headers: { 'content-type': 'application/json' } })).status, 401);
  const started = await fetch(app.url + '/api/studio', { method: 'POST', headers, body });
  assert.equal(started.status, 202);
  const { activityId } = (await started.json()) as { activityId: string };
  await (await fetch(app.url + '/api/activity/' + activityId, { headers })).text();
  const result = (await (await fetch(app.url + '/api/activity/' + activityId + '/result', { headers })).json()) as { summary: string };
  assert.equal(result.summary, 'Review accepted');
  await writeFile(join(f.dir, 'control.json'), JSON.stringify({ ...f.control, epoch: 2 }));
  const stale = (await (await fetch(app.url + '/api/activity/' + activityId + '/result', { headers })).json()) as { failed: boolean };
  assert.equal(stale.failed, true);
  assert.equal(parseWorkspaceUiArgs(['--live', '--store-root', f.root]).storeRoot, f.root);
  for (const args of [
    ['--live', '--store-root'],
    ['--live', '--store-root', 'a', '--store-root', 'b'],
  ])
    assert.throws(() => parseWorkspaceUiArgs(args), /INVALID_STORE_ROOT/);
});

for (const status of ['findings', 'failed'] as const) {
  test(`an injected ${status} host takes precedence over the default completed review`, async t => {
    const f = await fixture(t);
    const token = 'controlled-studio-token';
    const version = 'controlled-v1';
    const app = await startWorkspaceUiServer({
      port: 0,
      standalone: true,
      token,
      storeRoot: f.root,
      studio: {
        reviewHost: {
          current: async taskId => ({
            taskId,
            version,
            verified: true,
            authorizedRefs: ['evidence-9'],
            review: { taskId, version, status, evidenceRefs: ['evidence-9'], findings: status === 'findings' ? [{ severity: 'warning', line: 3, evidenceRef: 'evidence-9' }] : [] },
          }),
        },
      },
    });
    t.after(() => app.close());
    const headers = { 'content-type': 'application/json', 'x-operator-token': token };
    const start = await fetch(app.url + '/api/studio', { method: 'POST', headers, body: JSON.stringify({ workflow: 'UC-06', action: 'review', taskId: f.state.taskId, version }) });
    assert.equal(start.status, 202);
    const { activityId } = (await start.json()) as { activityId: string };
    await (await fetch(app.url + '/api/activity/' + activityId, { headers })).text();
    const result = (await (await fetch(app.url + '/api/activity/' + activityId + '/result', { headers })).json()) as { summary: string };
    assert.equal(result.summary, status === 'findings' ? 'Changes requested' : 'Review failed');
  });
}
