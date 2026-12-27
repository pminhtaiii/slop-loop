/** Hosted production restart. Only network boundaries (GitHub and model providers) use loopback transports. */
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Apply before loading any application module, including the loopback transport itself.
// Neither the child nor the driver can follow a redirect or send an operator token off-host.
function loopback(value) {
  const url = new URL(value);
  assert.equal(url.protocol, 'http:');
  assert.equal(url.hostname, '127.0.0.1');
  assert.ok(url.port && !url.username && !url.password);
  return url;
}
if (import.meta.main) {
  const native = globalThis.fetch;
  globalThis.fetch = (url, init) => native(loopback(url), { ...init, redirect: 'error' });
}
const { failureCategory, failureLine } = await import('./repair.mjs');

const parentStages = new Set([
  'startup',
  'images',
  'provision',
  'lifecycle',
  'registration',
  'plan',
  'import',
  'start',
  'consent',
  'initial-workspace',
  'approve-plan',
  'apply',
  'patched-workspace',
  'approve-verification',
  'checkpoint',
  'foreign',
  'reopen',
  'stale-action',
  'pending',
  'race',
  'receipt',
  'receipt-reopen',
  'verified',
  'receipt-workspace',
  'receipt-files',
  'receipt-diff',
  'receipt-owner',
  'receipt-review',
  'receipt-checks',
  'receipt-reproduction',
  'receipt-focused',
  'receipt-regression',
  'receipt-negative',
  'receipt-bound',
  'replay-copy',
  'replay-quote',
  'replay-suite',
]);
const backendStages = new Set([
  'startup',
  'registration',
  'transport',
  'runtime',
  'provisioner',
  'custody',
  'source',
  'studio',
  'listening',
  'snapshot',
  'start',
  'admitted',
  'bind',
  'bound',
  'bind-refused',
  'start-refused',
  'decision',
  'resume',
  'unknown',
  'evidence',
  'groq-http',
]);
const backend = process.argv[2] === 'backend';
let current = 'startup';
function stage(value) {
  assert.ok((backend ? backendStages : parentStages).has(value));
  current = value;
  if (backend) process.send({ type: 'stage', stage: value });
  else console.log('Recovery stage', value);
}

// Only these fixed source names and numeric line positions can reach CI. Never send error bodies.
function location(error) {
  for (const frame of typeof error?.stack === 'string' ? error.stack.split('\n').slice(1) : []) {
    if (!frame.startsWith('    at ')) continue;
    const line = frame.split(import.meta.url)[1]?.match(/^:(\d{1,6}):\d+\)?$/)?.[1];
    if (line) return 'recovery-http.mjs:' + line;
  }
  return failureLine(error);
}
function reportFailure(error) {
  const failure = { type: 'failure', stage: current, category: failureCategory(error), line: location(error) };
  if (backend && process.connected) process.send(failure, () => process.exit(1));
  else {
    console.error('Recovery parent failed', failure.stage, failure.category, failure.line);
    process.exit(1);
  }
}

function backendMessage(proc, message) {
  if (message?.type === 'stage') {
    if (backendStages.has(message.stage)) console.log('Recovery backend', message.stage);
    return;
  }
  if (message?.type === 'failure') {
    const categories = ['timeout', 'assertion', 'missing-input', 'permissions', 'dependency', 'process-failed', 'syntax', 'type', 'range', 'error', 'unexpected'];
    const local = /^(?:repair|repair-host|repair-provider|recovery-http)\.mjs:\d{1,6}$/;
    console.error(
      'Recovery backend failed',
      backendStages.has(message.stage) ? message.stage : 'unknown',
      categories.includes(message.category) ? message.category : 'unexpected',
      typeof message.line === 'string' && local.test(message.line) ? message.line : 'unknown',
    );
    return;
  }
  proc.emit('reply', message);
}

async function child() {
  const [{ registration, config, token, source, stateRoot, recovery, history }] = await once(process, 'message');
  stage('registration');
  assert.ok(recovery === 'record' || recovery === 'reopen');
  assert.equal(config.selectedStore, join(stateRoot, 'store'));
  stage('transport');
  const { credential, model, openProvider } = await import('./repair-provider.mjs');
  const provider = await openProvider(source, history?.calls);
  globalThis.fetch = provider.transport;
  // Like the SAVE10 host, establish the external transport before the assessor captures fetch at module evaluation.
  stage('runtime');
  const { startPilotStudio } = await import('../../scripts/pilot/studio.mjs');
  const { createIssueReader } = await import('../../src/runtime/issue-pilot-import.ts');
  const { observeDelivery } = await import('./repair-host.mjs');
  const { createWorkspaceProvisioner, loadWorkspaceProvisioning, originalWorkspaceProvisioning } = await import('../../src/foundation/docker-workspace-provisioning.ts');
  stage('provisioner');
  const provisioner = createWorkspaceProvisioner(config);
  stage('custody');
  const workspaceProvisioning = await loadWorkspaceProvisioning(provisioner);
  assert.equal(workspaceProvisioning.kind, 'workspace-provisioning');
  const original = await originalWorkspaceProvisioning(workspaceProvisioning);
  assert.equal(original?.store, config.selectedStore);
  assert.match(original.containerId, /^[a-f0-9]{64}$/);
  stage('source');
  const issue = await createIssueReader(provider.source)(provider.url, AbortSignal.timeout(10000));
  assert.equal(issue.status, 'ready');
  const reportDigest = issue.report.digest;
  if (history) assert.equal(history.digest, reportDigest);
  const questionModel = 'gemini-2.5-flash';
  const prices = Object.fromEntries([model, questionModel, 'gemini-decision-2'].map(key => [key, { input: 0, output: 0 }]));
  const permitsText = text => !text.includes(credential) && !text.includes(token);
  const stages = [];
  const onStage = event => {
    if (backendStages.has(event)) stage(event);
    if (['start', 'decision', 'resume'].includes(event)) stages.push(event);
  };
  stage('studio');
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
    stage('listening');
    process.send({ url: studio.url, issueUrl: provider.url, digest: reportDigest });
    const [message] = await once(process, 'message');
    stage('snapshot');
    assert.equal(message, 'snapshot');
  });
  process.send({ stages, accepted, admissions, calls: provider.calls, review: provider.evidence.review, rejected: provider.rejected(), budget: studio.budget.snapshot() });
}

// Only simulated provider history crosses the process boundary. Studio must independently
// recover owner state, costs and approval. Never copy previous counts into a fresh call ledger.
const histories = new WeakMap();
function rememberCalls(host, token, digest, observation) {
  const { calls, budget } = observation;
  assert.equal(observation.rejected, 0);
  assert.deepEqual(observation.stages, ['start', 'decision', 'resume', 'decision']);
  assert.equal(observation.accepted.length, 0);
  assert.ok([3, 4].includes(calls.coder));
  assert.deepEqual(calls, { decision: 1, triage: 2, coder: calls.coder, review: 0 });
  assert.equal(budget.unknown, false);
  assert.equal(budget.calls, calls.decision + calls.triage + calls.coder);
  assert.equal(budget.entries.length, budget.calls);
  histories.set(host, { token, digest, calls: { ...calls } });
}

export async function startRecoveryBackend(host, config, token, recovery) {
  const proc = fork(new URL(import.meta.url), ['backend'], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced' });
  proc.on('message', message => backendMessage(proc, message));
  const exit = once(proc, 'exit');
  const receive = async () =>
    Promise.race([
      once(proc, 'reply', { signal: AbortSignal.timeout(90000) }).then(([value]) => value),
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
    const original = histories.get(host);
    const history = recovery === 'reopen' && original?.token === token ? { digest: original.digest, calls: original.calls } : undefined;
    if (history) histories.delete(host);
    proc.send({ registration: { ...host.registration, workspaceProvisioning: undefined }, config, token, recovery, source: host.source, stateRoot: host.stateRoot, history });
    const info = await ready;
    assert.equal(loopback(info.url).origin, info.url);
    assert.match(info.digest, /^[a-f0-9]{64}$/);
    return {
      ...info,
      pid: proc.pid,
      kill,
      async snapshot() {
        const result = receive();
        proc.send('snapshot');
        const observation = await result;
        if (recovery === 'record') rememberCalls(host, token, info.digest, observation);
        return observation;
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
      body: JSON.stringify(action ? { url: backend.issueUrl, digest: backend.digest, action } : { url: backend.issueUrl }),
      signal: AbortSignal.timeout(300000),
      redirect: 'error',
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, 'ready');
    assert.equal(body.report.digest, backend.digest);
    assert.equal(body.report.url, backend.issueUrl);
    if (!action) {
      assert.equal(body.automatic, true);
      return;
    }
    assert.equal(typeof body.result?.message, 'string');
    return body.result;
  };
}
function choice(result, label) {
  const next = result.actions?.find(row => row.label === label)?.action;
  assert.ok(next);
  return next;
}
const silent = { decision: 0, triage: 0, coder: 0, review: 0 };
const open = () => ({ kind: 'start', key: randomUUID() });

async function exercise(host, replay, config) {
  const { workspace, compareFiles, verifyDelivery } = await import('./repair-host.mjs');
  assert.ok(config);
  const token = randomUUID();
  stage('plan');
  const original = await startRecoveryBackend(host, config, token, 'record');
  let initial, prior, stale, applied;
  try {
    const post = api(original, token);
    stage('import');
    await post();
    stage('start');
    const start = await post(open());
    stage('consent');
    const plan = await post(choice(start, 'Start isolated repair'));
    stage('initial-workspace');
    initial = await workspace(host);
    compareFiles(host, initial.path, false);
    stage('approve-plan');
    const approval = await post(choice(plan, 'Approve'));
    stage('apply');
    const patch = await post(choice(approval, 'Resume'));
    stage('patched-workspace');
    applied = await workspace(host);
    compareFiles(host, applied.path, true);
    assert.deepEqual(applied.ids, initial.ids);
    assert.equal(applied.path, initial.path);
    stage('approve-verification');
    stale = choice(await post(choice(patch, 'Approve')), 'Resume');
    stage('checkpoint');
    prior = await original.snapshot();
    assert.deepEqual(prior.stages, ['start', 'decision', 'resume', 'decision']);
    assert.equal(prior.calls.decision, 1);
    assert.equal(prior.calls.triage, 2);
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
    stage('stale-action');
    assert.equal((await post(stale)).message, 'Repair recovery unavailable. Check owner state.');
    stage('pending');
    const ready = await post(open());
    assert.equal(ready.message, 'Approved. Resume explicitly to continue.');
    assert.equal(ready.details.match(/patch_applied · success/g)?.length, 1);
    assert.equal((await workspace(host)).revision, applied.revision);
    const fresh = choice(ready, 'Resume');
    assert.notEqual(fresh.token, stale.token);
    stage('race');
    const results = await Promise.all([post(fresh), post(fresh)]);
    const after = await replacement.snapshot();
    if (after.rejected) console.error('Recovery provider rejected request');
    else if (after.calls.review !== 1) console.error('Recovery review count mismatch');
    else if (after.accepted.length !== 1) console.error('Recovery completion count mismatch');
    else if (!results.some(row => row.outcome === 'delivered')) console.error('Recovery delivery projection unavailable');
    assert.deepEqual(results.map(r => r.message).sort(), ['Completed', 'Repair recovery unavailable. Check owner state.']);
    completed = results.find(row => row.outcome === 'delivered');
    assert.match(completed.details, /Review accepted/);
    stage('receipt');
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
    const { isolatedHost } = await import('./repair-host.mjs');
    await isolatedHost(root, stage, exercise);
    stage('verified');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
if (import.meta.main) await main().catch(reportFailure);
