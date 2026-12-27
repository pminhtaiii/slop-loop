/** Hosted production restart. Only network boundaries (GitHub and model providers) use loopback transports. */
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { credential, model, openProvider } from './repair-provider.mjs';
import { compareFiles, isolatedHost, observeDelivery, verifyDelivery, workspace } from './repair-host.mjs';
import { createWorkspaceProvisioner, loadWorkspaceProvisioning } from '../../src/foundation/docker-workspace-provisioning.ts';
import { createIssueReader } from '../../src/runtime/issue-pilot-import.ts';
import { startPilotStudio } from '../../scripts/pilot/studio.mjs';

async function child() {
  const [{ registration, config, token, source, stateRoot, recovery }] = await once(process, 'message');
  // A handle cannot be serialized or inherited. Every PID revalidates the original issuance.
  const workspaceProvisioning = await loadWorkspaceProvisioning(createWorkspaceProvisioner(config));
  assert.equal(workspaceProvisioning.kind, 'workspace-provisioning');
  const provider = await openProvider(source);
  globalThis.fetch = provider.transport;
  const issue = await createIssueReader(provider.source)(provider.url, AbortSignal.timeout(10000));
  assert.equal(issue.status, 'ready');
  const reportDigest = issue.report.digest;
  const questionModel = 'gemini-2.5-flash';
  const prices = Object.fromEntries([model, questionModel, 'gemini-decision-2'].map(key => [key, { input: 0, output: 0 }]));
  const permitsText = text => !text.includes(credential) && !text.includes(token);
  const stages = [];
  const onStage = event => {
    if (['start', 'decision', 'resume'].includes(event)) stages.push(event);
  };
  const studio = await startPilotStudio({
    token,
    source: provider.source,
    approved: provider.approved,
    questionModel,
    investigationModel: model,
    permitsText,
    apiKey: credential,
    storeRoot: join(stateRoot, 'assessment'),
    authorization: { released: true, rehearsed: true, credentials: true, models: true, docker: true, freeOnly: true, maxCalls: 16, maxMs: 600000, maxMicroUsd: 0, prices },
    repairRegistration: { ...registration, workspaceProvisioning, reportDigest, permitsText, onStage, recovery },
  });
  const { accepted, admissions } = await observeDelivery(async () => {
    process.send({ url: studio.url, issueUrl: provider.url, digest: reportDigest });
    const [message] = await once(process, 'message');
    assert.equal(message, 'snapshot');
  });
  process.send({ stages, accepted, admissions, calls: provider.calls, review: provider.evidence.review, rejected: provider.rejected(), budget: studio.budget.snapshot() });
}

export async function startRecoveryBackend(host, config, token, recovery) {
  const proc = fork(new URL(import.meta.url), ['backend'], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced' });
  const exit = once(proc, 'exit');
  const receive = async () =>
    Promise.race([
      once(proc, 'message', { signal: AbortSignal.timeout(90000) }).then(([value]) => value),
      exit.then(() => {
        throw Error('Backend exited');
      }),
    ]);
  const kill = async () => {
    assert.ok(proc.kill('SIGKILL'));
    const [, signal] = await exit;
    assert.equal(signal, 'SIGKILL');
  };
  try {
    const ready = receive();
    proc.send({ registration: { ...host.registration, workspaceProvisioning: undefined }, config, token, recovery, source: host.source, stateRoot: host.stateRoot });
    return {
      ...(await ready),
      pid: proc.pid,
      kill,
      snapshot() {
        const result = receive();
        proc.send('snapshot');
        return result;
      },
    };
  } catch (error) {
    if (proc.exitCode === null && !proc.signalCode) await kill();
    throw error;
  }
}

function api(backend, token) {
  return async action => {
    const response = await fetch(backend.url + '/api/conversations/issues', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-operator-token': token },
      body: JSON.stringify({ url: backend.issueUrl, digest: backend.digest, action }),
      signal: AbortSignal.timeout(300000),
      redirect: 'error',
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.report.digest, backend.digest);
    assert.equal(body.status, 'ready');
    return body.result;
  };
}
function choice(result, label) {
  const next = result.actions?.find(row => row.label === label)?.action;
  assert.ok(next);
  return next;
}
const stage = value => console.log('Recovery stage', value);
const silent = { decision: 0, triage: 0, coder: 0, review: 0 };
const open = () => ({ kind: 'start', key: randomUUID() });

async function exercise(host, replay, config) {
  assert.ok(config);
  const token = randomUUID();
  stage('plan');
  const original = await startRecoveryBackend(host, config, token, 'record');
  let initial, prior, stale, applied;
  try {
    const post = api(original, token);
    const start = await post(open());
    const plan = await post(choice(start, 'Start isolated repair'));
    initial = await workspace(host);
    compareFiles(host, initial.path, false);
    const approval = await post(choice(plan, 'Approve'));
    stage('apply');
    const patch = await post(choice(approval, 'Resume'));
    applied = await workspace(host);
    compareFiles(host, applied.path, true);
    assert.deepEqual(applied.ids, initial.ids);
    assert.equal(applied.path, initial.path);
    stale = choice(await post(choice(patch, 'Approve')), 'Resume');
    prior = await original.snapshot();
    assert.deepEqual(prior.stages, ['start', 'decision', 'resume', 'decision']);
    assert.equal(prior.calls.review, 0);
    assert.equal(prior.rejected, 0);
    assert.equal(prior.accepted.length, 0);
    assert.equal(prior.budget.unknown, false);
    assert.equal(
      prior.budget.calls,
      Object.values(prior.calls).reduce((a, b) => a + b, 0),
    );
  } finally {
    await original.kill();
  }
  stage('foreign');
  const other = randomUUID();
  const foreign = await startRecoveryBackend(host, config, other, 'reopen');
  try {
    const result = await api(foreign, other)(open());
    assert.equal(result.message, 'Repair recovery unavailable. Check owner state.');
    const observation = await foreign.snapshot();
    assert.deepEqual(observation.calls, silent);
    assert.deepEqual(observation.stages, []);
    assert.deepEqual(observation.accepted, []);
    assert.equal(observation.rejected, 0);
  } finally {
    await foreign.kill();
  }
  stage('reopen');
  const replacement = await startRecoveryBackend(host, config, token, 'reopen');
  let completed;
  try {
    assert.notEqual(original.pid, replacement.pid);
    const post = api(replacement, token);
    assert.equal((await post(stale)).message, 'Repair recovery unavailable. Check owner state.');
    const ready = await post(open());
    assert.equal(ready.message, 'Approved. Resume explicitly to continue.');
    assert.equal(ready.details.match(/patch_applied · success/g)?.length, 1);
    assert.equal((await workspace(host)).revision, applied.revision);
    const fresh = choice(ready, 'Resume');
    assert.notEqual(fresh.token, stale.token);
    stage('race');
    const results = await Promise.all([post(fresh), post(fresh)]);
    assert.deepEqual(results.map(r => r.message).sort(), ['Completed', 'Repair recovery unavailable. Check owner state.']);
    completed = results.find(row => row.outcome === 'delivered');
    assert.match(completed.details, /Review accepted/);
    const after = await replacement.snapshot();
    assert.equal(after.rejected, 0);
    assert.deepEqual(after.calls, { ...silent, review: 1 });
    assert.deepEqual(after.stages, ['resume']);
    assert.equal(after.budget.calls, prior.budget.calls + 1);
    assert.deepEqual(after.budget.entries.slice(0, prior.budget.calls), prior.budget.entries);
    assert.equal(after.budget.unknown, false);
    const path = await verifyDelivery(host, initial, after.review, stage, after);
    replay(path, 900);
  } finally {
    await replacement.kill();
  }
  stage('receipt-reopen');
  const final = await startRecoveryBackend(host, config, token, 'reopen');
  try {
    const result = await api(final, token)(open());
    assert.deepEqual(result, completed);
    const receipt = await final.snapshot();
    assert.deepEqual(receipt.calls, silent);
    assert.deepEqual(receipt.stages, []);
    assert.deepEqual(receipt.accepted, []);
    assert.equal(receipt.rejected, 0);
    const settled = await workspace(host);
    assert.deepEqual(settled.ids, initial.ids);
    assert.equal(settled.revision, applied.revision);
    assert.equal(settled.state.node, 'Deliver');
  } finally {
    await final.kill();
  }
}
async function main() {
  assert.equal(process.env.CI, 'true');
  assert.equal(process.platform, 'linux');
  assert.equal(process.env.HOME, process.env.TMPDIR);
  assert.ok(!Object.keys(process.env).some(key => /TOKEN|SECRET|API_KEY|AUTH|PROXY|CREDENTIAL/.test(key)));
  if (process.argv[2] === 'backend') return child();
  assert.equal(process.argv[2], 'run');
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'studio-restart-')));
  try {
    await isolatedHost(root, stage, exercise);
    stage('verified');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
if (import.meta.main)
  await main().catch(() => {
    console.error('Studio recovery failed at the last recorded stage');
    process.exit(1);
  });
