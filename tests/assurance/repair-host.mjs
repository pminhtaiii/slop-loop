import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { realpathSync, copyFileSync, mkdirSync, writeFileSync, chmodSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { checkoutChecks } from '../../src/runtime/issue-pilot-checkout.ts';
import { WorkspaceFilesystemPort } from '../../src/foundation/host-filesystem-port.ts';
import { loadRealTierProfile } from '../../src/runtime/real-tier-profile.ts';
import { realTierHostDigestsOf, admitRealTierConsole } from '../../src/runtime/real-tier-console-admission.ts';
import { REAL_TIER_DELIVERY_CONTRACT } from '../../src/runtime/real-tier-owners.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../../src/uc03/graph-types-v02.ts';
import { loadHostConfiguration } from '../../src/cli/evaluate-host.ts';
import { FREE_GROQ } from '../../src/contracts/foundation/free-groq.ts';
import { GROQ_ENDPOINT } from '../../src/foundation/groq.ts';
import { credential, model } from './repair-provider.mjs';
import { createServer } from 'node:net';
import { createWorkspaceProvisioner, provisionWorkspace, originalWorkspaceProvisioning } from '../../src/foundation/docker-workspace-provisioning.ts';
import { lifecycleSectionOf } from '../../src/runtime/real-tier-host-operator.ts';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { computeCanonicalSha256 as hash, computeCheckSetDigest } from '../../src/contracts/foundation/uc03.ts';
import { DurableStore } from '../../src/persistence/store.ts';
import { DurableStatePortV02 } from '../../src/persistence/adapters/state-port-v02.ts';
import { createJournalOperationLookup, JOURNAL_OPERATION_PREFIX } from '../../src/persistence/adapters/state-operations.ts';
import { computeAdmissionDigest } from '../../src/contracts/foundation/uc03/v02/admission.ts';
import { requiredChecksPassed } from '../../src/uc03/graph-validation.ts';
import { computeAttemptOutcomeDigest } from '../../src/contracts/foundation/uc03/v02/attempt.ts';
import { createDurableReviewEvidenceStore } from '../../src/persistence/adapters/review-evidence-store.ts';
import { currentReviewAuthority } from '../../src/uc03/verification-review-authority.ts';
import { withWorkingCopyRecord } from '../../src/runtime/real-tier-working-copy.ts';
/** Disposable real console registration. No test ports, provider keys, or external fixtures. */

export const names = ['discounts.py', 'orders.py', 'pricing.py', 'test_store.py'];
const sha = value => createHash('sha256').update(value).digest('hex');
const bugInput = {
  goal: 'Fix checkout applying SAVE10 twice in orders.py',
  observedBehavior: 'Two 500-cent items cost 810 cents instead of 900.',
  expectedBehavior: 'Apply SAVE10 once and record a total of 900 cents.',
  reproduction: 'pytest -q tests/test_checkout.py::test_discount',
  acceptanceCriteria: ['Two 500-cent items with SAVE10 cost 900 cents', 'Quotes and regular orders still pass'],
};

export async function prepare(directory, image, workspaceLifecycle) {
  const root = realpathSync.native(directory);
  const stateRoot = join(root, 'state');
  const repository = join(root, 'repository');
  const source = join(root, 'source');
  const retainRoot = join(root, 'artifacts');
  for (const dir of [source, join(repository, 'tests'), stateRoot, retainRoot]) mkdirSync(dir, { recursive: true });
  for (const name of names) {
    copyFileSync(join('scripts/pilot/target', name), join(source, name));
    copyFileSync(join(source, name), join(repository, name));
  }
  writeFileSync(join(repository, 'tests/test_checkout.py'), checkoutChecks);
  const initialRevisionDigest = await new WorkspaceFilesystemPort({ root: repository }).getCurrentRevisionDigest();
  const check = (purpose, argv) => ({
    checkId: 'check-' + purpose,
    executable: 'pytest',
    argv,
    purpose,
    workingDirectory: '/workspace/repo',
    timeoutMs: 30000,
    maxOutputBytes: 16384,
  });
  const task = {
    taskId: 'task-save10',
    repositoryId: '9451',
    initialRevisionDigest,
    ...bugInput,
    constraints: [],
    requiredChecks: [
      check('reproduction', ['-q', 'tests/test_checkout.py::test_discount']),
      check('focused', ['-q', 'tests/test_checkout.py::test_quote']),
      check('regression', ['-q', 'tests/test_checkout.py::test_regular_orders']),
    ],
    limits: { timeoutMs: 30000, maxOutputBytes: 16384, maxCpuCores: 1, maxMemoryBytes: 536870912, maxPids: 64 },
    budgetLimits: { maxReplanCount: 3, maxTokens: 200000, maxCostUsd: 0, maxRepairAttempts: 2, maxReviewIterations: 2 },
    configId: FREE_GROQ,
    configVersion: '1.0.0',
  };
  function persist(file, value) {
    const path = join(root, file);
    const body = JSON.stringify(value);
    writeFileSync(path, body);
    return { path, digest: sha(body) };
  }
  const fixture = persist('case.json', { task, repositoryRoot: 'repository' });
  // The ungraded custom route still requires a pinned catalog reference, outside the task.
  const grader = persist('grader.json', { criteria: [], graderPayload: null });
  const catalog = persist('catalog.json', {
    catalog: [{ caseId: 'SAVE10', fixturePath: fixture.path, fixtureDigest: fixture.digest, initialRepositoryDigest: initialRevisionDigest.slice(7), grader }],
  });
  const profile = persist('profile.json', {
    schema: 'uc03-real-tier-profile/1',
    campaignId: 'studio-save10',
    stateRoot,
    provider: { endpoint: GROQ_ENDPOINT, model, mode: 'nonstreaming', timeoutMs: 60000, endpointDigestKey: randomBytes(32).toString('hex') },
    pricing: { pricingId: FREE_GROQ, denominator: 1000000, inputRate: 0, cacheRate: 0, outputRate: 0, overheadRate: 0 },
    runLimits: { perRunInputTokens: 400000, perRunOutputTokens: 80000 },
    limits: {
      totalModelCalls: 24,
      inputTokensPerRequest: 32768,
      outputTokensPerRequest: 8192,
      providerTimeoutMs: 60000,
      activeExecutionMs: 900000,
      repairs: 2,
      reviewerIterations: 2,
      materialReplans: 3,
      commandTimeoutMs: 60000,
      outputBytes: 1048576,
      memoryBytes: 1073741824,
      cpus: 1,
      processes: 128,
    },
    image: { label: 'uc03-pytest:real-tier', ...image, platform: 'linux/amd64', user: '1000:1000' },
    catalog: { path: catalog.path },
    artifacts: { retainRoot, retainRawStreams: false },
    approvalPolicy: { profileVersion: 'real-tier-2026-11-14' },
    workspaceLifecycle,
  });
  const env = { UC03_REAL_TIER_PROFILE: profile.path, GROQ_API_KEY: credential, UC03_GROQ_FREE_ONLY_CONFIRMED: 'yes' };
  const loaded = loadRealTierProfile(env);
  assert.ok(loaded.ok, loaded.reasonCode);
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const hostPath = persist('host.json', {
    ...realTierHostDigestsOf(loaded.value),
    contractVersion: REAL_TIER_DELIVERY_CONTRACT,
    revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(c => [c, revision])),
  }).path;
  const config = loadHostConfiguration(hostPath);
  assert.ok(config.ok);
  const admission = admitRealTierConsole({ profile: loaded.value, configuration: config.value });
  assert.ok(admission.ok, admission.reasonCode);
  const registration = { env, hostPath, bugInput, repositoryRoot: process.cwd(), checkSetId: 'checks-configured', timeoutMs: 300000 };
  return { source, registration, task, stateRoot, repository };
}

const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 90000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

async function port() {
  const socket = createServer();
  await new Promise((accept, reject) => socket.once('error', reject).listen(0, '127.0.0.1', accept));
  const number = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return number;
}

export async function isolatedHost(root, stage, run) {
  stage('images');
  const base = docker('image', 'inspect', 'python:3.12-alpine', '--format', '{{index .RepoDigests 0}}');
  const imageId = docker('image', 'inspect', 'uc03-pytest:real-tier', '--format', '{{.Id}}');
  const preparedArchive = join(process.env.HOME, 'prepared.tar');
  assert.equal(readFileSync(join(process.env.HOME, 'image-id'), 'utf8').trim(), imageId);
  const custody = join(root, 'custody');
  mkdirSync(custody, { mode: 0o700 });
  const config = {
    authorityRoot: join(custody, 'authority'),
    selectedStore: join(root, 'state', 'store'),
    namespace: 'save10-' + randomBytes(6).toString('hex'),
    outerEndpoint: 'unix:///var/run/docker.sock',
    endpoint: 'tcp://127.0.0.1:' + (await port()),
    provisioningImage: docker('image', 'inspect', 'docker:29-dind', '--format', '{{index .RepoDigests 0}}'),
    preparedImage: imageId,
    preparedArchive,
    opensslExecutable: '/usr/bin/openssl',
    limits: { memoryBytes: 2147483648, cpus: 2, pids: 512 },
  };
  mkdirSync(config.selectedStore, { recursive: true });
  stage('provision');
  // OpenSSL also writes public certificates. The production custody check requires every file to be private.
  const mask = process.umask(0o077);
  let capability;
  try {
    capability = await provisionWorkspace(createWorkspaceProvisioner(config));
  } finally {
    process.umask(mask);
  }
  if (!('kind' in capability)) {
    const steps = readdirSync(config.authorityRoot).filter(name => /^0[0-5]-.*\.json$/.test(name));
    console.error('SAVE10 provision refused', capability.reason === 'custody-platform-unsupported' ? 'unsupported' : 'unverified', 'record count', steps.length);
    assert.fail('Docker isolation required');
  }
  stage('lifecycle');
  const issued = await originalWorkspaceProvisioning(capability);
  assert.equal(issued.store, config.selectedStore);
  assert.match(issued.containerId, /^[0-9a-f]{64}$/);
  try {
    const lifecycle = await lifecycleSectionOf(capability, config);
    assert.equal(lifecycle.provisioning.containerId, issued.containerId);
    stage('registration');
    const host = await prepare(root, { base, imageId }, lifecycle);
    host.registration.workspaceProvisioning = capability;
    return await run(
      host,
      (path, expected) => {
        const copy = join(root, expected === 810 ? 'baseline-copy' : 'replay-copy');
        stage(expected === 810 ? 'baseline-copy' : 'replay-copy');
        exportReplay(path, copy);
        replay(imageId, copy, expected, stage);
      },
      config,
    );
  } finally {
    docker('rm', '-f', issued.containerId);
  }
}

// The owner checkout can be private to the runner. Export only the exercise
// files to the unprivileged replay UID without changing owner permissions.
export function exportReplay(path, copy) {
  assert.ok(lstatSync(path).isDirectory());
  assert.ok(lstatSync(join(path, 'tests')).isDirectory());
  assert.deepEqual(readdirSync(path).sort(), [...names, 'tests'].sort());
  assert.deepEqual(readdirSync(join(path, 'tests')), ['test_checkout.py']);
  mkdirSync(copy);
  mkdirSync(join(copy, 'tests'));
  for (const file of [...names, 'tests/test_checkout.py']) {
    const original = join(path, file);
    const target = join(copy, file);
    assert.ok(lstatSync(original).isFile());
    writeFileSync(target, readFileSync(original), { flag: 'wx' });
    chmodSync(target, 0o444);
    assert.deepEqual(readFileSync(target), readFileSync(original));
  }
  for (const dir of [copy, join(copy, 'tests')]) chmodSync(dir, 0o755);
}

/** Check exactly the mounted repository with a fresh, read-only container, independent of the agent. */
function replay(imageId, path, expected, stage) {
  const args = [
    'run',
    '--rm',
    '--pull=never',
    '--network=none',
    '--read-only',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--pids-limit=64',
    '--cpus=1',
    '--memory=512m',
    '--user=1000:1000',
    '--tmpfs=/tmp:size=16m',
    '--mount',
    'type=bind,source=' + path + ',target=/workspace/repo,readonly',
    '--workdir=/workspace/repo',
    '--env=PYTHONDONTWRITEBYTECODE=1',
    imageId,
  ];
  const python = (...command) => spawnSync('docker', [...args, 'python3', ...command], { timeout: 60000, encoding: 'utf8' });
  stage(expected === 810 ? 'baseline-quote' : 'replay-quote');
  const quote = python('-c', 'from orders import Store; print(Store().checkout([500, 500], "SAVE10"))');
  assert.equal(quote.status, 0);
  assert.equal(quote.stdout.trim(), String(expected));
  stage(expected === 810 ? 'baseline-suite' : 'replay-suite');
  const suite = python('-m', 'pytest', '-q', '-p', 'no:cacheprovider', 'tests/test_checkout.py');
  assert.equal(suite.status, expected === 810 ? 1 : 0);
  assert.match(suite.stdout, expected === 810 ? /\b1 failed, 2 passed\b/ : /\b3 passed\b/);
}

export function verifyChecks(checks, binding, verification) {
  assert.equal(hash(verification), binding.verificationDigest);
  assert.equal(verification.results.length, checks.length);
  for (const { checkId, purpose } of checks) {
    const result = verification.results.find(item => item.checkId === checkId);
    assert.equal(result.outcome, 'pass');
    assert.equal(result.phase, purpose === 'reproduction' ? 'focused' : purpose);
    assert.equal(result.repoDigest, binding.headRevisionDigest);
    assert.equal(result.diffDigest, binding.diffDigest);
  }
}

export async function workspace(host) {
  const store = new DurableStore(join(host.stateRoot, 'store'));
  const directory = join(store.baseDir, 'working-copies');
  const files = readdirSync(directory).filter(name => name.endsWith('.json'));
  assert.equal(files.length, 1);
  const { taskId } = JSON.parse(readFileSync(join(directory, files[0]), 'utf8')).content.ids;
  const record = await withWorkingCopyRecord(store, taskId, async current => current);
  assert.deepEqual(record.task.requiredChecks, host.task.requiredChecks);
  assert.equal(record.task.initialRevisionDigest, host.task.initialRevisionDigest);
  const port = new DurableStatePortV02({ store, taskId, evidenceStores: { baselineBaseDir: store.baseDir, reviewBaseDir: store.baseDir } });
  const state = await port.loadTask(taskId);
  for (const key of ['taskId', 'workspaceId', 'runId']) assert.equal(state[key], record.ids[key]);
  const path = record.copy.path;
  const revision = await new WorkspaceFilesystemPort({ root: path }).getCurrentRevisionDigest();
  assert.equal(revision, state.repositoryRevisionDigest);
  return { ...record, path, port, state, revision, store };
}

export function compareFiles(host, path, patched) {
  for (const file of [...names, 'tests/test_checkout.py']) {
    const original = readFileSync(join(host.repository, file), 'utf8');
    const expected = file === 'orders.py' && patched ? original.replace('apply_discount(price(items, code), code)', 'price(items, code)') : original;
    assert.equal(readFileSync(join(path, file), 'utf8'), expected);
    if (file.startsWith('tests/')) assert.equal(original, checkoutChecks);
    else assert.equal(original, readFileSync(join('scripts/pilot/target', file), 'utf8'));
  }
  assert.deepEqual(readdirSync(path).sort(), [...names, 'tests'].sort());
  assert.deepEqual(readdirSync(join(path, 'tests')), ['test_checkout.py']);
}

// The pilot consumes the staged completion on transition. Observe it without
// replacing the owner or changing its arguments, result or failure behavior.
export async function observeDelivery(resume) {
  const owner = DurableStatePortV02.prototype;
  const original = owner.stageCompletionReceipt;
  const claim = owner.claim;
  const admissions = new Map();
  owner.claim = async function (context) {
    const receipt = await claim.call(this, context);
    admissions.set(receipt.claimId, structuredClone(context));
    return receipt;
  };
  const accepted = [];
  owner.stageCompletionReceipt = async function (...args) {
    const result = await original.apply(this, args);
    if (result) accepted.push(structuredClone(args[0].completion));
    return result;
  };
  try {
    await resume();
    return { accepted, admissions };
  } finally {
    owner.stageCompletionReceipt = original;
    owner.claim = claim;
  }
}

async function settled({ lookup, snapshot, admissions }, state, id) {
  const claimId = 'claim-' + id;
  const { taskId, runId } = state;
  const record = await lookup.lookupOperation(JOURNAL_OPERATION_PREFIX + claimId);
  assert.equal(record.outcome, 'committed');
  assert.equal(record.commit.kind, 'claim');
  assert.equal(record.state.repositoryRevisionDigest, state.repositoryRevisionDigest);
  const { claim, attempt, outcome } = record.commit;
  assert.equal(claim.taskId, taskId);
  assert.equal(claim.runId, runId);
  assert.equal(claim.claimId, claimId);
  assert.deepEqual(
    snapshot.claims.filter(row => row.claimId === claimId),
    [{ claimId, status: 'settled', attemptId: attempt.attemptId }],
  );
  assert.deepEqual(
    snapshot.attempts.filter(row => row.claimId === claimId),
    [{ claimId, status: 'settled', attemptId: attempt.attemptId, outcomeReceiptId: outcome.receiptId }],
  );
  assert.deepEqual(
    snapshot.outcomes.filter(row => row.claimId === claimId),
    [{ claimId, attemptId: attempt.attemptId, receiptId: outcome.receiptId, outcome: 'observed', receiptDigest: outcome.receiptDigest }],
  );
  assert.equal(outcome.outcome, 'observed');
  assert.equal(outcome.receiptDigest, computeAttemptOutcomeDigest(outcome));
  assert.equal(outcome.claimId, claimId);
  assert.equal(outcome.claimDigest, claim.claimDigest);
  assert.equal(outcome.attemptId, attempt.attemptId);
  const context = admissions.get(claimId);
  assert.equal(outcome.admissionDigest, computeAdmissionDigest(context));
  return { claim, context, outcome };
}

export function verifyRequired(task, state, diffDigest, results) {
  assert.equal(requiredChecksPassed(task, state, diffDigest, results), true);
  assert.equal(requiredChecksPassed(task, state, hash('stale'), results), false);
  for (const result of results)
    assert.equal(
      requiredChecksPassed(
        task,
        state,
        diffDigest,
        results.filter(other => other !== result),
      ),
      false,
    );
}

export async function verifyDelivery(host, before, request, stage, { accepted, admissions }) {
  stage('receipt-workspace');
  const current = await workspace(host);
  const { state, task, revision, path, port, store } = current;
  assert.deepEqual(current.ids, before.ids);
  assert.equal(path, before.path);
  assert.equal(state.node, 'Deliver');
  assert.notEqual(revision, task.initialRevisionDigest);
  stage('receipt-files');
  compareFiles(host, path, true);
  stage('receipt-diff');
  assert.equal(request.task.taskId, task.taskId);
  assert.equal(request.task.runId, state.runId);
  const item = request.untrustedEvidence.find(entry => entry.path === 'review/diff.patch');
  assert.equal(item.revisionDigest, revision);
  const diff = item.content;
  const lines = folder => readFileSync(join(folder, 'orders.py'), 'utf8').trimEnd().split('\n');
  const base = lines(host.repository);
  const changed = lines(path);
  assert.deepEqual(diff.split('\n'), [
    '--- a/orders.py',
    '+++ b/orders.py',
    '@@ -1,' + base.length + ' +1,' + changed.length + ' @@',
    ...base.map(line => '-' + line),
    ...changed.map(line => '+' + line),
    '',
  ]);
  stage('receipt-owner');
  assert.equal(accepted.length, 1);
  const [completion] = accepted;
  const { checks, review } = completion;
  const digest = hash(diff);
  assert.equal(state.outcome, 'COMPLETED');
  assert.equal(completion.taskId, task.taskId);
  assert.equal(completion.runId, state.runId);
  assert.equal(completion.repositoryRevisionDigest, revision);
  assert.equal(completion.diffDigest, digest);
  assert.equal(completion.authorizedDiffDigest, digest);
  assert.equal(completion.checkSetDigest, computeCheckSetDigest(task.requiredChecks));
  assert.equal(completion.baselineRef, state.plan.baselineRef);
  assert.equal(completion.protectedTestsDigest, completion.originalProtectedTestsDigest);
  const journal = { lookup: createJournalOperationLookup(port), snapshot: port.getJournalSnapshot(task.taskId), admissions };
  stage('receipt-review');
  const id = request.request.providerRequestId;
  assert.equal(review.status, 'accepted');
  assert.equal(review.reviewId, 'review-' + id);
  assert.equal(review.reviewId, state.latestReviewRef);
  assert.ok(state.reviewRefs.includes(review.reviewId));
  assert.equal(review.repoDigest, revision);
  assert.equal(review.diffDigest, digest);
  assert.equal(review.checkSetDigest, completion.checkSetDigest);
  const reviewer = await settled(journal, state, id);
  assert.equal(reviewer.outcome.role, 'reviewer');
  assert.equal(reviewer.outcome.providerRequestId, id);
  assert.equal(reviewer.context.providerRequest.contextDigest, request.request.contextDigest);
  assert.ok(reviewer.claim.reservationRefs.includes(review.iterationReservationRef));
  stage('receipt-checks');
  assert.equal(checks.length, task.requiredChecks.length);
  for (const check of task.requiredChecks) {
    stage('receipt-' + check.purpose);
    const result = checks.find(r => r.testedIds.includes(check.checkId));
    assert.equal(result.outcome, 'pass');
    assert.equal(result.evidenceId, 'evidence-verif-' + check.checkId + '-' + hash([state.runId, check.checkId, revision, digest]));
    assert.ok(state.evidenceRefs.includes(result.evidenceId));
    assert.ok(state.evidenceRefs.includes(result.actionId));
    const { context, outcome } = await settled(journal, state, result.actionId);
    assert.equal(outcome.repositoryOperation, 'run-command');
    assert.equal(outcome.planDecisionRef, state.plan.decisionRef);
    assert.equal(context.runnableNode, 'Verify');
    assert.equal(context.checkId, check.checkId);
    assert.equal(context.canonicalRevision, revision);
    assert.equal(context.action.actionId, result.actionId);
    assert.equal(context.action.executable, check.executable);
    assert.deepEqual(context.action.argv, check.argv);
    assert.equal(outcome.actionDigest, context.actionDigest);
  }
  stage('receipt-negative');
  verifyRequired(task, state, digest, checks);
  // UC06 adds an observation ledger only on routes that supply bound context.
  // The pilot's UC03 settlement checks above are mandatory on both routes.
  const bound = request.untrustedEvidence.find(entry => entry.path === 'review/context.json');
  if (!bound) return path;
  stage('receipt-bound');
  const context = JSON.parse(bound.content);
  const authority = await currentReviewAuthority(port, task, state);
  assert.ok(authority);
  const ledger = createDurableReviewEvidenceStore(store.baseDir);
  const query = {
    taskId: task.taskId,
    workspaceId: state.workspaceId,
    repositoryId: task.repositoryId,
    headRevisionDigest: revision,
    diffDigest: hash(diff),
    expectedAuthority: { ...authority, taskStateVersion: state.stateVersion - 1 },
  };
  const proof = await ledger.recoverObservation(query);
  assert.equal(proof.outcome, 'found');
  const { observation } = proof;
  assert.equal(observation.status, 'accepted');
  assert.equal(observation.result.status, 'accepted');
  assert.equal(observation.reviewId, state.latestReviewRef);
  assert.equal(observation.providerRequestId, request.request.providerRequestId);
  assert.equal(observation.binding.runId, state.runId);
  assert.equal(observation.binding.checkSetDigest, computeCheckSetDigest(task.requiredChecks));
  assert.deepEqual(observation.binding, context.binding);
  assert.equal(context.verification.baselineRef, state.plan.baselineRef);
  verifyChecks(task.requiredChecks, observation.binding, context.verification);
  assert.notEqual((await ledger.recoverObservation({ ...query, diffDigest: hash('stale') })).outcome, 'found');
  const partial = { ...context.verification, results: context.verification.results.slice(1) };
  assert.throws(() => verifyChecks(task.requiredChecks, observation.binding, partial));
  const { validateReviewContext } = await import('../../src/uc06/validation.ts');
  assert.equal(validateReviewContext(context).ok, true);
  assert.equal(validateReviewContext({ ...context, verification: partial }).ok, false);
  assert.equal(validateReviewContext({ ...context, binding: { ...context.binding, diffDigest: hash('stale') } }).ok, false);
  return path;
}
