import { seedStatePortV02, withStatePortSeedV02 } from '../fixtures/state-port-v02-seed.ts';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { computeAttemptOutcomeDigest, computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import type { AdmissionContextV02, RepositoryAdmissionContextV02 } from '../../../src/contracts/foundation/uc03.ts';
import type { InterruptedAttemptQueryV02, InterruptedAttemptObservationV02 } from '../../../src/persistence/adapters/state-port-v02-interrupted-attempt.ts';
import { StatePortStore } from '../../../src/persistence/adapters/state-port-v02-storage.ts';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { DockerWorkspaceManager } from '../../../src/foundation/docker-workspace.ts';
import { createPatchOutcomeReceipt, RepositoryPatchReceiver } from '../../../src/foundation/repository-outcome.ts';
import { recoverDurableInterruptedPatchAttempt } from '../../../src/foundation/durable-interrupted-attempt-recovery.ts';
import { buildPossibleLaunchEvidenceRef } from '../../../src/contracts/foundation/uc03/v02/provider-launch-evidence.ts';
import { applyAdmittedPatch } from '../../../src/runtime/real-tier-patch-receiver.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { DurableStatePortV02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import {
  createTestAdmissionTaskStateV02,
  createTestExecutorIdentityV02,
  createTestRepositoryCommandAdmissionContextV02,
  createTestRepositoryAdmissionContextV02,
  createTestRepositoryOutcomeReceiptV02,
  createTestProviderAdmissionContextV02,
  createTestProviderOutcomeReceiptV02,
} from '../support/uc03/state-fixtures.ts';

const context = createTestRepositoryCommandAdmissionContextV02();

function cleanup(root: string): void {
  const target = resolve(root);
  const within = relative(resolve(tmpdir()), target);
  assert.ok(within && !within.startsWith('..') && !within.includes(':') && target.includes('uc04-interrupted-'));
  rmSync(target, { recursive: true, force: true });
}

async function fixture(root: string, admission: AdmissionContextV02 = context) {
  const store = new DurableStore(root);
  await store.init();
  const port = new DurableStatePortV02({
    store,
    taskId: admission.taskId,
    initialControl: {
      controlVersion: admission.expectedControlVersion,
      epoch: admission.expectedEpoch,
      activeAuthorityRef:
        admission.subjectKind === 'repository-action'
          ? admission.policyAuthorityRef
          : {
              policyId: admission.providerIdentity.pricingPolicyId,
              policyVersion: admission.providerIdentity.pricingPolicyVersion,
              configId: admission.providerIdentity.configId,
              configVersion: admission.providerIdentity.configVersion,
              issuerKeyRef: admission.providerIdentity.issuerKeyRef,
              decisionAuthorityGeneration: admission.providerIdentity.decisionAuthorityGeneration,
            },
    },
  });
  const task = createTestAdmissionTaskStateV02(admission);
  await port.transition(
    {
      ...task,
      budgetLedgers: [...(task.budgetLedgers ?? []), { scope: 'task', kind: 'timeoutMs', limit: 60000, consumed: 0, reservations: [], unit: 'count', configurationId: 'config-v1', version: 1 }],
    },
    0,
  );
  const claim = await port.claim(admission);
  assert.ok(claim.claimId);
  const attempt = await port.beginAttempt(
    claim.claimId,
    createTestExecutorIdentityV02({ payloadDigest: admission.subjectKind === 'repository-action' ? admission.actionDigest : admission.requestContentDigest }),
  );
  assert.ok(attempt.attemptId);
  const query = { taskId: admission.taskId, runId: admission.runId, workspaceId: task.workspaceId, claimId: claim.claimId, attemptId: attempt.attemptId };
  return { port, claim, attempt, query };
}

if (!process.argv.includes('--interrupted-child')) {
  test('interrupted lookup returns the actual durable attempt and explicit no-outcome', async () => {
    const root = mkdtempSync(join(tmpdir(), 'uc04-interrupted-'));
    try {
      const { port, claim, attempt, query } = await fixture(root);
      assert.equal(await port.readOpenOutcome(attempt.attemptId), null);
      const result = await port.readInterruptedAttempt(query);
      assert.ok(result);
      assert.equal(result.outcome.status, 'no-outcome');
      assert.deepEqual(result.admission, JSON.parse(JSON.stringify(context)));
      assert.deepEqual(result.claim, claim);
      assert.deepEqual(result.attempt, attempt);
      assert.deepEqual(result.task, await port.loadTask(context.taskId));
    } finally {
      cleanup(root);
    }
  });

  test('interrupted lookup refuses unrecognized caller request identity instead of ignoring it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'uc04-interrupted-'));
    try {
      const { port, query } = await fixture(root);
      assert.equal(await port.readInterruptedAttempt({ ...query, providerRequestId: 'foreign-request' } as typeof query), null);
    } finally {
      cleanup(root);
    }
  });

  test('foreign, unsafe and missing identities refuse before any persistent change', async () => {
    const root = mkdtempSync(join(tmpdir(), 'uc04-interrupted-'));
    try {
      const { port, query } = await fixture(root);
      const before = dataHashes(root);
      for (const key of ['taskId', 'runId', 'workspaceId', 'claimId', 'attemptId'] as const) {
        for (const value of ['foreign', '../escape', '']) assert.equal(await port.readInterruptedAttempt({ ...query, [key]: value }), null, key);
      }
      assert.equal(await port.readInterruptedAttempt({ ...query, admission: { ...context, runId: 'foreign' } }), null);
      assert.deepEqual(dataHashes(root), before);
      const missingStore = new DurableStore(join(root, 'never-created'));
      const missingPort = new DurableStatePortV02({ store: missingStore });
      assert.equal(await missingPort.readInterruptedAttempt({ ...query, attemptId: '../unsafe' }), null, 'unsafe query refuses without even opening lock directory');
    } finally {
      cleanup(root);
    }
  });

  test('recorded uncertainty stays recorded; returned nested observations are detached', async () => {
    const root = mkdtempSync(join(tmpdir(), 'uc04-interrupted-'));
    try {
      const { port, claim, attempt, query } = await fixture(root);
      const receipt = createTestRepositoryOutcomeReceiptV02(claim, attempt, context, { outcome: 'uncertain' });
      assert.deepEqual(await port.recordOutcome(receipt), { outcome: 'uncertain', receiptId: receipt.receiptId });
      const before = dataHashes(root);
      const result = await port.readInterruptedAttempt({ ...query, admission: context });
      assert.ok(result);
      assert.deepEqual(result.outcome, { status: 'recorded-outcome', receipt });
      const original = structuredClone(result);
      const mutable = result as unknown as {
        admission: { action: { argv: string[] } };
        task: { acceptanceCriteria: string[] };
        trustedAdmission: { executionProfile: { isolationProfileRef: string } };
        outcome: { receipt: { evidenceRefs: unknown[] } };
      };
      mutable.admission.action.argv.push('mutated');
      mutable.task.acceptanceCriteria.push('mutated');
      mutable.trustedAdmission.executionProfile.isolationProfileRef = 'mutated';
      mutable.outcome.receipt.evidenceRefs.length = 0;
      assert.deepEqual(await port.readInterruptedAttempt(query), original);
      assert.deepEqual(dataHashes(root), before);
    } finally {
      cleanup(root);
    }
  });

  test('confirmed dispatch remains a distinct durable fact with no outcome', async () => {
    const root = mkdtempSync(join(tmpdir(), 'uc04-interrupted-'));
    try {
      const { port, claim, attempt, query } = await fixture(root);
      assert.equal(
        (
          await port.confirmDispatch({
            claimId: claim.claimId,
            attemptId: attempt.attemptId,
            expectedEpoch: attempt.epoch,
            expectedControlVersion: attempt.postBeginControlVersion,
            payloadDigest: attempt.executorIdentity.payloadDigest,
          })
        ).outcome,
        'dispatched',
      );
      const before = dataHashes(root);
      const result = await port.readInterruptedAttempt(query);
      assert.ok(result);
      assert.equal(result.claimStatus, 'dispatched');
      assert.equal(result.attemptStatus, 'dispatched');
      assert.equal(result.outcome.status, 'no-outcome');
      assert.equal(await port.readOpenOutcome(attempt.attemptId), null);
      assert.deepEqual(dataHashes(root), before);
    } finally {
      cleanup(root);
    }
  });

  test('provider request, pricing, finite bounds and charged budgets survive exact lookup', async () => {
    const root = mkdtempSync(join(tmpdir(), 'uc04-interrupted-'));
    try {
      const admission = createTestProviderAdmissionContextV02();
      const { port, query } = await fixture(root, admission);
      const before = dataHashes(root);
      const result = await port.readInterruptedAttempt({ ...query, admission });
      assert.ok(result);
      assert.deepEqual(result.admission, JSON.parse(JSON.stringify(admission)));
      assert.deepEqual(result.task.budgetLedgers, (await port.loadTask(admission.taskId))?.budgetLedgers);
      assert.equal(await port.readInterruptedAttempt({ ...query, admission: { ...admission, providerRequestId: 'foreign-request' } }), null);
      assert.equal(await port.readInterruptedAttempt({ ...query, admission: { ...admission, providerIdentity: { ...admission.providerIdentity, pricingPolicyVersion: 'foreign' } } }), null);
      assert.deepEqual(dataHashes(root), before);
    } finally {
      cleanup(root);
    }
  });

  test('corrupt, ambiguous, incomplete and stale durable evidence never becomes no-outcome', async () => {
    const root = mkdtempSync(join(tmpdir(), 'uc04-interrupted-'));
    try {
      const { port, claim, attempt, query } = await fixture(root);
      const storage = new StatePortStore(port.store);
      const claimPath = port.store.getClaimPath(query.taskId, query.claimId);
      const attemptPath = storage.statePath(query.taskId, `attempt-${query.attemptId}.json`);
      const originalClaim = readFileSync(claimPath, 'utf8');
      const originalAttempt = readFileSync(attemptPath, 'utf8');
      const storedClaim = JSON.parse(originalClaim);
      const storedAttempt = JSON.parse(originalAttempt);
      const storedTask = await port.loadTask(query.taskId);
      assert.ok(storedTask);
      const corruptions: readonly [string, string][] = [
        [claimPath, '{'],
        [claimPath, JSON.stringify({ ...storedClaim, context: { ...storedClaim.context, actionDigest: `sha256:${'f'.repeat(64)}` } })],
        [claimPath, JSON.stringify({ ...storedClaim, receipt: { ...storedClaim.receipt, claimDigest: `sha256:${'f'.repeat(64)}` } })],
        [attemptPath, JSON.stringify({ ...storedAttempt, receipt: { ...storedAttempt.receipt, preAttemptControlVersion: 100 } })],
        [
          attemptPath,
          JSON.stringify({ ...storedAttempt, receipt: { ...storedAttempt.receipt, executorIdentity: { ...storedAttempt.receipt.executorIdentity, payloadDigest: `sha256:${'f'.repeat(64)}` } } }),
        ],
        [storage.statePath(query.taskId, 'outcome-unreadable.json'), '{'],
        [storage.statePath(query.taskId, `link-outcome-${query.attemptId}.json`), JSON.stringify({ schemaVersion: 1, claimId: claim.claimId, attemptId: attempt.attemptId, receiptId: 'missing' })],
      ];
      for (const [path, content] of corruptions) {
        writeFileSync(path, content);
        const before = dataHashes(root);
        assert.equal(await port.readInterruptedAttempt(query), null, path);
        assert.deepEqual(dataHashes(root), before);
        writeFileSync(claimPath, originalClaim);
        writeFileSync(attemptPath, originalAttempt);
        if (![claimPath, attemptPath].includes(path)) rmSync(path);
      }
      for (const value of [
        { ...storedTask, runId: 'new-run' },
        { ...storedTask, budgetLedgers: [] },
        { ...storedTask, stateVersion: storedTask.stateVersion + 1 },
      ]) {
        await seedStatePortV02(port.store, query.taskId, [{ record: { kind: 'task' }, value }]);
        const before = dataHashes(root);
        assert.equal(await port.readInterruptedAttempt(query), null);
        assert.deepEqual(dataHashes(root), before);
        await seedStatePortV02(port.store, query.taskId, [{ record: { kind: 'task' }, value: storedTask }]);
      }
      const receipt = createTestRepositoryOutcomeReceiptV02(claim, attempt, context, { outcome: 'uncertain' });
      await port.recordOutcome(receipt);
      const outcomePath = storage.statePath(query.taskId, `outcome-${receipt.receiptId}.json`);
      const originalOutcome = readFileSync(outcomePath, 'utf8');
      writeFileSync(outcomePath, JSON.stringify({ ...receipt, receiptDigest: `sha256:${'f'.repeat(64)}` }));
      let before = dataHashes(root);
      assert.equal(await port.readInterruptedAttempt(query), null);
      assert.deepEqual(dataHashes(root), before);
      writeFileSync(outcomePath, originalOutcome);
      writeFileSync(storage.statePath(query.taskId, 'outcome-second.json'), JSON.stringify({ ...receipt, receiptId: 'second' }));
      before = dataHashes(root);
      assert.equal(await port.readInterruptedAttempt(query), null);
      assert.deepEqual(dataHashes(root), before);
    } finally {
      cleanup(root);
    }
  });

  for (const pendingStatus of ['attempting', 'dispatched'] as const)
    test(`recorded uncertainty completes its mixed ${pendingStatus} claim and uncertain attempt tail`, async () => {
      const root = mkdtempSync(join(tmpdir(), 'uc04-interrupted-'));
      try {
        const admission = createTestRepositoryAdmissionContextV02();
        const { port, query, claim, attempt } = await fixture(root, admission);
        if (pendingStatus === 'dispatched') {
          assert.equal(
            (
              await port.confirmDispatch({
                claimId: claim.claimId,
                attemptId: attempt.attemptId,
                expectedEpoch: attempt.epoch,
                expectedControlVersion: attempt.postBeginControlVersion,
                payloadDigest: attempt.executorIdentity.payloadDigest,
              })
            ).outcome,
            'dispatched',
          );
        }
        const storage = new StatePortStore(port.store);
        const pendingClaim = await storage.readClaim(query.taskId, claim.claimId);
        assert.ok(pendingClaim);
        assert.equal(pendingClaim.status, pendingStatus);
        const receipt = createPatchOutcomeReceipt(claim, attempt, admission, 'uncertain');
        assert.equal((await port.recordOutcome(receipt)).receiptId, receipt.receiptId);
        // Controlled crash prefix: outcome/link and uncertain attempt committed, claim write not yet committed.
        await storage.writeClaim(query.taskId, pendingClaim);
        const heldTask = await port.loadTask(query.taskId);
        const beforeLookup = dataHashes(root);
        const observation = await port.readInterruptedAttempt(query);
        assert.ok(observation);
        assert.equal(observation.claimStatus, pendingStatus);
        assert.equal(observation.attemptStatus, 'uncertain');
        assert.deepEqual(observation.outcome, { status: 'recorded-outcome', receipt: structuredClone(receipt) });
        assert.deepEqual(dataHashes(root), beforeLookup, 'discovery never repairs or rewrites the tail');
        const recovered = await recoverDurableInterruptedPatchAttempt(port, query);
        assert.equal(recovered?.status, 'uncertain-held');
        assert.equal(recovered?.observation.claimStatus, 'uncertain');
        assert.equal(recovered?.observation.attemptStatus, 'uncertain');
        assert.deepEqual(await port.loadTask(query.taskId), heldTask, 'charges and reservation holds are unchanged');
        assert.equal(readdirSync(dirname(storage.statePath(query.taskId, 'control.json'))).filter(name => name.startsWith('outcome-')).length, 1);
        const stable = dataHashes(root);
        const fresh = new DurableStatePortV02({ store: new DurableStore(root), taskId: query.taskId });
        assert.equal((await recoverDurableInterruptedPatchAttempt(fresh, query))?.status, 'uncertain-held');
        assert.deepEqual(dataHashes(root), stable, 'fresh-owner repeat adds no outcome, charge or effect');
      } finally {
        cleanup(root);
      }
    });

  test('possible-launch flags require exact opaque proof during interrupted discovery', async () => {
    const root = mkdtempSync(join(tmpdir(), 'uc04-interrupted-'));
    try {
      const admission = createTestProviderAdmissionContextV02();
      const { port, query, claim, attempt } = await fixture(root, admission);
      const receipt = createTestProviderOutcomeReceiptV02(claim, attempt, admission, { outcome: 'uncertain' });
      assert.equal((await port.recordOutcome(receipt)).receiptId, receipt.receiptId);
      const storage = new StatePortStore(port.store);
      const claimPath = port.store.getClaimPath(query.taskId, claim.claimId);
      const attemptPath = storage.statePath(query.taskId, `attempt-${attempt.attemptId}.json`);
      const outcomePath = storage.statePath(query.taskId, `outcome-${receipt.receiptId}.json`);
      const originals = new Map([claimPath, attemptPath, outcomePath].map(path => [path, readFileSync(path, 'utf8')]));
      for (const flaggedPath of [claimPath, attemptPath]) {
        const record = JSON.parse(originals.get(flaggedPath) ?? '{}');
        writeFileSync(flaggedPath, JSON.stringify({ ...record, possibleLaunch: true }));
        const before = dataHashes(root);
        assert.equal(await port.readInterruptedAttempt(query), null, 'a private possible-launch flag cannot replace its opaque receipt proof');
        assert.deepEqual(dataHashes(root), before);
        const proof = buildPossibleLaunchEvidenceRef(admission, claim, attempt);
        const valid = { ...receipt, evidenceRefs: [...receipt.evidenceRefs, proof] };
        writeFileSync(outcomePath, JSON.stringify({ ...valid, receiptDigest: computeAttemptOutcomeDigest(valid) }));
        assert.equal((await port.readInterruptedAttempt(query))?.outcome.status, 'recorded-outcome');
        const foreign = { ...valid, evidenceRefs: [...receipt.evidenceRefs, { ...proof, digest: `sha256:${'f'.repeat(64)}` }] };
        writeFileSync(outcomePath, JSON.stringify({ ...foreign, receiptDigest: computeAttemptOutcomeDigest(foreign) }));
        const foreignBefore = dataHashes(root);
        assert.equal(await port.readInterruptedAttempt(query), null);
        assert.deepEqual(dataHashes(root), foreignBefore);
        for (const [path, text] of originals) writeFileSync(path, text);
      }
    } finally {
      cleanup(root);
    }
  });

  test('malformed provider launch evidence refuses despite a valid outer receipt digest', async () => {
    const root = mkdtempSync(join(tmpdir(), 'uc04-interrupted-'));
    try {
      const admission = createTestProviderAdmissionContextV02();
      const { port, query, claim, attempt } = await fixture(root, admission);
      const receipt = createTestProviderOutcomeReceiptV02(claim, attempt, admission, { outcome: 'uncertain' });
      assert.equal((await port.recordOutcome(receipt)).receiptId, receipt.receiptId);
      const malformed = { ...receipt, evidenceRefs: [...receipt.evidenceRefs, { reference: `provider-launch-attempted:${attempt.attemptId}`, digest: `sha256:${'f'.repeat(64)}` }] };
      const storage = new StatePortStore(port.store);
      writeFileSync(storage.statePath(query.taskId, `outcome-${receipt.receiptId}.json`), JSON.stringify({ ...malformed, receiptDigest: computeAttemptOutcomeDigest(malformed) }));
      const before = dataHashes(root);
      assert.equal(await port.readInterruptedAttempt(query), null);
      assert.deepEqual(dataHashes(root), before);
    } finally {
      cleanup(root);
    }
  });

  test('lookup refuses a busy owner lock, then reads the current run after release', async () => {
    const root = mkdtempSync(join(tmpdir(), 'uc04-interrupted-'));
    try {
      const { port, query } = await fixture(root);
      let expiredSeed: (() => Promise<void>) | undefined;
      await withStatePortSeedV02(port.store, query.taskId, async fixture => {
        expiredSeed = () => fixture.seed([]);
        const before = dataHashes(root);
        await assert.rejects(() => port.readInterruptedAttempt(query), /busy \/ already locked/);
        assert.deepEqual(dataHashes(root), before);
        const task = await port.loadTask(query.taskId);
        assert.ok(task);
        await fixture.seed([{ record: { kind: 'task' }, value: { ...task, runId: 'new-run' } }]);
      });
      assert.ok(expiredSeed);
      await assert.rejects(expiredSeed, /lock scope has ended/);
      const before = dataHashes(root);
      assert.equal(await port.readInterruptedAttempt(query), null);
      assert.deepEqual(dataHashes(root), before);
    } finally {
      cleanup(root);
    }
  });

  test('parent kills live receiver before first outcome delegation; new PID discovers unchanged durable facts', { timeout: 25000 }, async t => {
    const root = mkdtempSync(join(tmpdir(), 'uc04-interrupted-'));
    const children: ChildProcess[] = [];
    try {
      const a = launchChild('effect', root);
      children.push(a);
      const closedA = once(a, 'close');
      const barrier = (await childMessage(a)) as {
        type: string;
        pid: number;
        admission: RepositoryAdmissionContextV02;
        claim: InterruptedAttemptObservationV02['claim'];
        attempt: InterruptedAttemptObservationV02['attempt'];
      };
      assert.equal(barrier.type, 'before-first-recordOutcome');
      assert.equal(barrier.pid, a.pid);
      assert.equal(a.exitCode, null);
      assert.equal(readFileSync(join(root, 'workspace', 'calculator.py'), 'utf8'), 'new\n');
      const storage = new DurableStore(join(root, 'store'));
      const port = new DurableStatePortV02({ store: storage, taskId: barrier.admission.taskId });
      const query = {
        taskId: barrier.admission.taskId,
        runId: barrier.admission.runId,
        workspaceId: barrier.admission.workspaceId,
        claimId: barrier.claim.claimId,
        attemptId: barrier.attempt.attemptId,
        admission: barrier.admission,
      };
      const claimState = await port.readClaimState(query.claimId);
      assert.ok(claimState);
      assert.equal(claimState.status, 'attempting');
      assert.deepEqual(claimState.claim, barrier.claim);
      assert.deepEqual(claimState.attempt, barrier.attempt);
      const state = new StatePortStore(storage);
      const names = readdirSync(join(storage.claimDir, query.taskId, 'v02'));
      assert.deepEqual(
        names.filter(name => name.startsWith('outcome-') || name.startsWith('link-outcome-')),
        [],
      );
      const durableClaim = await state.readClaim(query.taskId, query.claimId);
      assert.ok(durableClaim);
      assert.deepEqual(durableClaim.context, barrier.admission);
      const before = dataHashes(root);
      assert.equal(a.kill('SIGKILL'), true, 'the parent kills the still-live barrier process');
      const [code, signal] = await closedA;
      assert.ok(signal === 'SIGKILL' || (process.platform === 'win32' && typeof code === 'number' && code !== 0), `unexpected termination ${code}/${signal}`);
      assert.notEqual(a.exitCode, 0);
      const b = launchChild('restore', root, query);
      children.push(b);
      const closedB = once(b, 'close');
      const restored = (await childMessage(b)) as { type: string; pid: number; observation: InterruptedAttemptObservationV02 };
      assert.equal(restored.type, 'restored');
      assert.equal(restored.pid, b.pid);
      assert.notEqual(restored.pid, barrier.pid);
      const [restoreCode, restoreSignal] = await closedB;
      assert.equal(restoreCode, 0);
      assert.equal(restoreSignal, null);
      assert.equal(restored.observation.outcome.status, 'no-outcome');
      assert.deepEqual(restored.observation.admission, barrier.admission);
      assert.deepEqual(restored.observation.trustedAdmission, durableClaim.trustedAdmissionContext);
      assert.deepEqual(restored.observation.originalTask, durableClaim.taskSnapshot);
      assert.deepEqual(restored.observation.claim, barrier.claim);
      assert.deepEqual(restored.observation.attempt, barrier.attempt);
      assert.deepEqual(restored.observation.task, await port.loadTask(query.taskId));
      assert.deepEqual(dataHashes(root), before, 'restore writes no task/accounting/outcome/workspace data');
      t.diagnostic(
        JSON.stringify({
          tier: 'controlled policy/controller; actual durable adapter, foundation receiver and production filesystem patch',
          pidA: barrier.pid,
          pidB: restored.pid,
          termination: { code, signal },
          before,
          after: dataHashes(root),
        }),
      );
    } finally {
      for (const child of children) {
        if (child.exitCode === null && child.signalCode === null) {
          const closed = once(child, 'close');
          child.kill('SIGKILL');
          await closed;
        }
      }
      cleanup(root);
    }
  });
}

function dataHashes(root: string): Record<string, string> {
  const result: Record<string, string> = {};
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === 'locks') continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else result[relative(root, path)] = createHash('sha256').update(readFileSync(path)).digest('hex');
    }
  };
  visit(root);
  return result;
}

function launchChild(mode: string, root: string, query?: InterruptedAttemptQueryV02): ChildProcess {
  const child = fork(fileURLToPath(import.meta.url), ['--interrupted-child', mode, root, JSON.stringify(query ?? null)], { execArgv: [], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  return child;
}

function childMessage(child: ChildProcess): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-4000);
    });
    const timer = setTimeout(() => {
      finish();
      reject(new Error('Child barrier watchdog expired: infrastructure failure'));
    }, 15000);
    const onError = (error: Error): void => {
      finish();
      reject(error);
    };
    const onExit = (code: number | null, signal: string | null): void => {
      finish();
      reject(new Error(`Child exited before IPC: ${code}/${signal} ${stderr}`));
    };
    const onMessage = (message: unknown): void => {
      finish();
      resolve(message);
    };
    const finish = (): void => {
      clearTimeout(timer);
      child.off('error', onError);
      child.off('exit', onExit);
      child.off('message', onMessage);
    };
    child.once('error', onError);
    child.once('exit', onExit);
    child.once('message', onMessage);
  });
}

async function childMain(mode: string, root: string, query: InterruptedAttemptQueryV02): Promise<void> {
  if (mode === 'restore') {
    const port = new DurableStatePortV02({ store: new DurableStore(join(root, 'store')), taskId: query.taskId });
    const observation = await port.readInterruptedAttempt(query);
    assert.ok(observation);
    process.send?.({ type: 'restored', pid: process.pid, observation });
    process.disconnect();
    return;
  }
  assert.equal(mode, 'effect');
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  writeFileSync(join(workspace, 'calculator.py'), 'old\n');
  const filesystem = new WorkspaceFilesystemPort({ root: workspace });
  const base = await filesystem.getCurrentRevisionDigest();
  const patch = {
    actionId: 'actual-patch',
    kind: 'apply_patch' as const,
    targetPaths: ['calculator.py'],
    baseRevisionDigest: base,
    patchContent: '--- a/calculator.py\n+++ b/calculator.py\n@@ -1 +1 @@\n-old\n+new\n',
  };
  const admission = createTestRepositoryAdmissionContextV02({
    canonicalRevision: base,
    action: patch,
    baseRevision: base,
    targetPaths: patch.targetPaths,
    patchDigest: computeCanonicalSha256(patch.patchContent),
  });
  // Admission and lifecycle controller are controlled; no provider or container is invoked.
  const store = new DurableStore(join(root, 'store'));
  await store.init();
  const port = new DurableStatePortV02({
    store,
    taskId: admission.taskId,
    initialControl: { controlVersion: admission.expectedControlVersion, epoch: admission.expectedEpoch, activeAuthorityRef: admission.policyAuthorityRef },
  });
  await port.transition(createTestAdmissionTaskStateV02(admission), 0);
  const manager = new DockerWorkspaceManager({ controller: { provenance: 'mock', createVolume: async () => undefined, hasVolume: async () => true, removeVolume: async () => undefined } });
  await manager.createWorkspace({
    taskId: admission.taskId,
    workspaceId: admission.workspaceId,
    initialRevisionDigest: base,
    profile: {
      profileId: admission.executionProfileId,
      image: 'controlled-image',
      imageDigest: `sha256:${'a'.repeat(64)}`,
      user: '1000:1000',
      readOnlyRootFilesystem: true,
      network: 'none',
      mounts: [],
      limits: { timeoutMs: 30000, maxMemoryBytes: 536870912, maxCpuCores: 1, maxPids: 32 },
    },
  });
  const delegate = port.recordOutcome.bind(port);
  let calls = 0;
  port.recordOutcome = async receipt => {
    assert.equal(++calls, 1, 'barrier is before the first outcome delegation');
    const actual = await port.readClaimState(receipt.claimId);
    assert.ok(actual?.attempt);
    process.send?.({ type: 'before-first-recordOutcome', pid: process.pid, admission, claim: actual.claim, attempt: actual.attempt });
    await new Promise<never>(() => {
      setInterval(() => undefined, 1000); /* Keep the barrier alive until parent SIGKILL. */
    });
    return delegate(receipt);
  };
  const receiver = new RepositoryPatchReceiver({
    fsPort: filesystem,
    statePort: port,
    workspaceManager: manager,
    guardCapability: { provenance: 'mock', capabilityId: 'controlled-read', taskId: admission.taskId, workspaceId: admission.workspaceId, mediateRead: async operation => operation.execute() },
    limits: { maxExcerptBytes: 4096, maxResultCount: 10 },
    adapterIdentity: 'controlled-patch',
    processIncarnation: `pid-${process.pid}`,
    fencingGeneration: 1,
    patchRecoveryHandoff: {
      prepare: async () => {
        throw new Error('Recovery is outside this witness');
      },
    },
    attemptStartRecoveryHandoff: { queryAttemptStart: async () => ({ outcome: 'unknown' }) },
    unattemptedClaimClosureHandoff: { closeUnattemptedClaim: async () => ({ closed: false, receiptId: '' }) },
    patchReceiver: async action => {
      const applied = await applyAdmittedPatch(filesystem, action, 4096);
      manager.setCanonicalRevision(admission.workspaceId, applied.newRevisionDigest);
      return applied;
    },
  });
  await receiver.applyPatch(patch, admission);
  throw new Error('Receiver unexpectedly passed the pre-outcome barrier');
}

if (process.argv.includes('--interrupted-child')) {
  const index = process.argv.indexOf('--interrupted-child');
  await childMain(process.argv[index + 1] ?? '', process.argv[index + 2] ?? '', JSON.parse(process.argv[index + 3] ?? 'null') as InterruptedAttemptQueryV02);
}
