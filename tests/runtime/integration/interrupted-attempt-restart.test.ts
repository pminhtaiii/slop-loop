import { seedStatePortV02, readStatePortSeedV02 } from '../fixtures/state-port-v02-seed.ts';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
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
import { RepositoryPatchReceiver, createPatchOutcomeReceipt } from '../../../src/foundation/repository-outcome.ts';
import { applyAdmittedPatch } from '../../../src/runtime/real-tier-patch-receiver.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { DurableStatePortV02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import {
  createTestAdmissionTaskStateV02,
  createTestExecutorIdentityV02,
  createTestRepositoryCommandAdmissionContextV02,
  createTestRepositoryAdmissionContextV02,
  createTestProviderAdmissionContextV02,
} from '../support/uc03/state-fixtures.ts';

import { recoverDurableInterruptedPatchAttempt } from '../../../src/foundation/durable-recovery-handoffs.ts';
function cleanup(root: string): void {
  const target = resolve(root);
  const within = relative(resolve(tmpdir()), target);
  assert.ok(within && !within.startsWith('..') && !within.includes(':') && target.includes('uc04-interrupted-'));
  rmSync(target, { recursive: true, force: true });
}

async function fixture(root: string, admission: AdmissionContextV02 = createTestRepositoryAdmissionContextV02()) {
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

async function assertFreshClaimBlocked(port: DurableStatePortV02, root: string, admission: RepositoryAdmissionContextV02): Promise<void> {
  const state = await port.loadTask(admission.taskId);
  assert.ok(state);
  const storage = new StatePortStore(port.store, state.taskId);
  const control = await storage.readControl(state.taskId, port.controlSeed);
  assert.ok(control.activeClaimId);
  const fresh = createTestRepositoryAdmissionContextV02({
    taskId: state.taskId,
    runId: state.runId,
    workspaceId: state.workspaceId,
    repositoryId: state.repositoryId,
    canonicalRevision: state.repositoryRevisionDigest,
    expectedTaskStateVersion: state.stateVersion,
    expectedControlVersion: control.controlVersion,
    expectedEpoch: control.epoch,
    runnableNode: state.node,
    action: { ...admission.action, actionId: `fresh-${admission.action.actionId}` },
    planDecisionRef: admission.planDecisionRef,
    planBindingDigest: admission.planBindingDigest,
    policyAuthorityRef: admission.policyAuthorityRef,
    baseRevision: admission.baseRevision,
    targetPaths: admission.targetPaths,
    patchDigest: admission.patchDigest,
    finiteBounds: admission.finiteBounds,
    reservationRefs: [`res-fresh-${admission.action.actionId}`],
  });
  const before = dataHashes(root);
  assert.equal((await port.claim(fresh)).claimId, '', 'the open uncertainty blocks a fresh current-version admission');
  assert.deepEqual(dataHashes(root), before);

  const matchedRoot = mkdtempSync(join(tmpdir(), 'uc04-interrupted-control-'));
  try {
    const matchedStore = new DurableStore(matchedRoot);
    await matchedStore.init();
    const matched = new StatePortStore(matchedStore, state.taskId);
    // Controlled matched state has the same versions/ledgers, but no active claim or history.
    await seedStatePortV02(matchedStore, state.taskId, [{ record: { kind: 'task' }, value: state }]);
    const withoutClaim = { ...control, activeClaimId: null };
    await matched.writeControl(state.taskId, withoutClaim);
    const owner = new DurableStatePortV02({ store: matchedStore, taskId: state.taskId });
    assert.ok((await owner.claim(fresh)).claimId, 'the identical admission passes without the active claim');
  } finally {
    cleanup(matchedRoot);
  }
}

if (!process.argv.includes('--interrupted-child')) {
  test('recovery requires the exact task-bound owner when tasks share a claim ID', async () => {
    const root = mkdtempSync(join(tmpdir(), 'uc04-interrupted-'));
    try {
      const first = await fixture(root);
      const unbound = new DurableStatePortV02({ store: first.port.store });
      const before = dataHashes(root);
      assert.equal(await recoverDurableInterruptedPatchAttempt(unbound, first.query), null);
      assert.deepEqual(dataHashes(root), before);
      const second = await fixture(root, createTestRepositoryAdmissionContextV02({ taskId: 'task-calc-002' }));
      assert.equal(second.claim.claimId, first.claim.claimId);
      assert.equal(await recoverDurableInterruptedPatchAttempt(second.port, first.query), null);
      assert.equal((await recoverDurableInterruptedPatchAttempt(first.port, first.query))?.status, 'uncertain-held');
      assert.equal((await recoverDurableInterruptedPatchAttempt(second.port, second.query))?.status, 'uncertain-held');
    } finally {
      cleanup(root);
    }
  });

  test('begun patch recovery records canonical uncertainty and retains charged state', async () => {
    const root = mkdtempSync(join(tmpdir(), 'uc04-interrupted-'));
    try {
      const { port, query, claim, attempt } = await fixture(root);
      const before = await port.loadTask(query.taskId);
      const result = await recoverDurableInterruptedPatchAttempt(port, query);
      assert.equal(result?.status, 'uncertain-held');
      const observation = await port.readInterruptedAttempt(query);
      assert.ok(observation);
      assert.equal(observation.outcome.status, 'recorded-outcome');
      if (observation.outcome.status !== 'recorded-outcome') assert.fail('outcome missing');
      assert.deepEqual(observation.outcome.receipt, structuredClone(createPatchOutcomeReceipt(claim, attempt, createTestRepositoryAdmissionContextV02(), 'uncertain')));
      assert.deepEqual(await port.loadTask(query.taskId), before);
    } finally {
      cleanup(root);
    }
  });

  test('closed forged, missing, foreign, corrupt and stale requests refuse without writes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'uc04-interrupted-'));
    try {
      const { port, query } = await fixture(root);
      const before = dataHashes(root);
      for (const key of ['taskId', 'runId', 'workspaceId', 'claimId', 'attemptId'] as const) {
        for (const value of ['missing', '../escape', '']) assert.equal(await recoverDurableInterruptedPatchAttempt(port, { ...query, [key]: value }), null);
      }
      for (const facts of [{ outcome: 'observed' }, { outcome: 'proven-not-dispatched' }, { observedUsage: {} }, { admission: { ...createTestRepositoryAdmissionContextV02(), runId: 'foreign' } }]) {
        assert.equal(await recoverDurableInterruptedPatchAttempt(port, { ...query, ...facts }), null);
      }
      assert.deepEqual(dataHashes(root), before);
      const storage = new StatePortStore(port.store);
      for (const record of [{ kind: 'claim', id: query.claimId }, { kind: 'attempt', id: query.attemptId }, { kind: 'task' }] as const) {
        const original = await readStatePortSeedV02(port.store, query.taskId, record);
        await seedStatePortV02(port.store, query.taskId, [{ record, text: '{' }]);
        const corrupt = dataHashes(root);
        assert.equal(await recoverDurableInterruptedPatchAttempt(port, query), null);
        assert.deepEqual(dataHashes(root), corrupt);
        await seedStatePortV02(port.store, query.taskId, [{ record, value: original }]);
      }
      const task = await port.loadTask(query.taskId);
      assert.ok(task);
      await seedStatePortV02(port.store, query.taskId, [{ record: { kind: 'task' }, value: { ...task, stateVersion: task.stateVersion + 1 } }]);
      const stale = dataHashes(root);
      assert.equal(await recoverDurableInterruptedPatchAttempt(port, query), null);
      assert.deepEqual(dataHashes(root), stale);
      await seedStatePortV02(port.store, query.taskId, [{ record: { kind: 'task' }, value: task }]);
      // Controlled stale-epoch fixture; the lookup must retain E1's exact epoch refusal.
      const control = port.readControlHead(query.taskId);
      assert.ok(control);
      await storage.writeControl(query.taskId, { ...control, epoch: control.epoch + 1 });
      const fenced = dataHashes(root);
      assert.equal(await recoverDurableInterruptedPatchAttempt(port, query), null);
      assert.deepEqual(dataHashes(root), fenced);
    } finally {
      cleanup(root);
    }
  });

  test('provider and command attempts remain unsupported without writes', async () => {
    for (const admission of [createTestProviderAdmissionContextV02(), createTestRepositoryCommandAdmissionContextV02()]) {
      const root = mkdtempSync(join(tmpdir(), 'uc04-interrupted-'));
      try {
        const { port, query } = await fixture(root, admission);
        assert.ok(await port.readInterruptedAttempt(query));
        const before = dataHashes(root);
        assert.equal(await recoverDurableInterruptedPatchAttempt(port, query), null);
        assert.deepEqual(dataHashes(root), before);
      } finally {
        cleanup(root);
      }
    }
  });

  test('concurrent recovery, reply loss and conflicting old actor preserve one canonical hold', async () => {
    const root = mkdtempSync(join(tmpdir(), 'uc04-interrupted-'));
    try {
      const { port, query, claim, attempt } = await fixture(root);
      const admission = createTestRepositoryAdmissionContextV02();
      const before = await port.loadTask(query.taskId);
      const other = new DurableStatePortV02({ store: new DurableStore(root), taskId: query.taskId });
      // Overlap two recoveries after the first owner read, avoiding an intentional busy-lock refusal.
      const entered = Promise.withResolvers<undefined>();
      const release = Promise.withResolvers<undefined>();
      const first = recoverDurableInterruptedPatchAttempt(
        {
          taskId: port.taskId,
          readInterruptedAttempt: port.readInterruptedAttempt.bind(port),
          recordOutcome: async receipt => {
            entered.resolve(undefined);
            await release.promise;
            return port.recordOutcome(receipt);
          },
        },
        query,
      );
      const completed = first.then(
        value => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      let firstResult: Awaited<typeof first> | undefined;
      let second;
      try {
        const reachedEntry = await Promise.race([entered.promise.then(() => true), completed.then(() => false)]);
        assert.equal(reachedEntry, true, 'first recovery exited before its recordOutcome barrier');
        second = await recoverDurableInterruptedPatchAttempt(other, query);
      } finally {
        release.resolve(undefined);
        const settled = await completed;
        if (!settled.ok) throw settled.error;
        firstResult = settled.value;
      }
      assert.equal(second?.status, 'uncertain-held');
      assert.equal(firstResult?.status, 'uncertain-held');
      const hashes = dataHashes(root);
      assert.equal(Object.keys(hashes).filter(path => /[\\/]outcome-/.test(path)).length, 1);
      const receipt = createPatchOutcomeReceipt(claim, attempt, admission, 'uncertain');
      const observed = createPatchOutcomeReceipt(claim, attempt, admission, 'observed', `sha256:${'b'.repeat(64)}`);
      assert.equal((await port.recordOutcome(observed)).receiptId, '', 'old actor cannot turn the held uncertainty into success');
      const conflicting = { ...receipt, executorIdentity: { ...receipt.executorIdentity, processIncarnation: 'old-actor' } };
      assert.equal((await port.recordOutcome({ ...conflicting, receiptDigest: computeAttemptOutcomeDigest(conflicting) })).receiptId, '');
      assert.deepEqual(dataHashes(root), hashes);
      assert.deepEqual(await port.loadTask(query.taskId), before);
      await assertFreshClaimBlocked(port, root, admission);
    } finally {
      cleanup(root);
    }

    const lostRoot = mkdtempSync(join(tmpdir(), 'uc04-interrupted-'));
    try {
      const { port, query } = await fixture(lostRoot);
      const record = port.recordOutcome.bind(port);
      const lostReply = new Error('record reply lost after commit');
      await assert.rejects(
        () =>
          recoverDurableInterruptedPatchAttempt(
            {
              taskId: port.taskId,
              readInterruptedAttempt: port.readInterruptedAttempt.bind(port),
              recordOutcome: async receipt => {
                await record(receipt);
                throw lostReply;
              },
            },
            query,
          ),
        error => error === lostReply,
      );
      const committed = dataHashes(lostRoot);
      assert.equal((await recoverDurableInterruptedPatchAttempt(port, query))?.status, 'uncertain-held');
      assert.deepEqual(dataHashes(lostRoot), committed);
    } finally {
      cleanup(lostRoot);
    }
  });

  test('owner read/record errors propagate; neutral record replies cannot invent a hold', async () => {
    const root = mkdtempSync(join(tmpdir(), 'uc04-interrupted-'));
    try {
      const { port, query } = await fixture(root);
      const before = dataHashes(root);
      const fault = new Error('owner IO unavailable');
      await assert.rejects(
        () =>
          recoverDurableInterruptedPatchAttempt(
            {
              taskId: port.taskId,
              readInterruptedAttempt: async () => {
                throw fault;
              },
              recordOutcome: port.recordOutcome.bind(port),
            },
            query,
          ),
        error => error === fault,
      );
      await assert.rejects(
        () =>
          recoverDurableInterruptedPatchAttempt(
            {
              taskId: port.taskId,
              readInterruptedAttempt: port.readInterruptedAttempt.bind(port),
              recordOutcome: async () => {
                throw fault;
              },
            },
            query,
          ),
        error => error === fault,
      );
      assert.equal(
        await recoverDurableInterruptedPatchAttempt(
          { taskId: port.taskId, readInterruptedAttempt: port.readInterruptedAttempt.bind(port), recordOutcome: async () => ({ outcome: 'already-recorded', receiptId: '' }) },
          query,
        ),
        null,
      );
      const storage = new StatePortStore(port.store);
      await storage.locked(query.taskId, async () => {
        await assert.rejects(() => recoverDurableInterruptedPatchAttempt(port, query), /busy \/ already locked/);
      });
      assert.deepEqual(dataHashes(root), before);
    } finally {
      cleanup(root);
    }
  });

  test('partial uncertain owner receipt completes its durable tail before reporting a hold', async () => {
    const root = mkdtempSync(join(tmpdir(), 'uc04-interrupted-'));
    try {
      const { port, query, claim, attempt } = await fixture(root);
      const receipt = createPatchOutcomeReceipt(claim, attempt, createTestRepositoryAdmissionContextV02(), 'uncertain');
      const storage = new StatePortStore(port.store);
      await storage.writeJson(storage.statePath(query.taskId, `outcome-${receipt.receiptId}.json`), receipt);
      await storage.writeJson(storage.statePath(query.taskId, `link-outcome-${attempt.attemptId}.json`), {
        schemaVersion: 1,
        claimId: claim.claimId,
        attemptId: attempt.attemptId,
        receiptId: receipt.receiptId,
      });
      const before = await port.loadTask(query.taskId);
      assert.equal((await port.readInterruptedAttempt(query))?.claimStatus, 'attempting');
      const result = await recoverDurableInterruptedPatchAttempt(port, query);
      assert.ok(result);
      assert.equal(result.status, 'uncertain-held');
      assert.equal(result.observation.claimStatus, 'uncertain');
      assert.equal(result.observation.attemptStatus, 'uncertain');
      assert.deepEqual(result.observation.outcome, { status: 'recorded-outcome', receipt: structuredClone(receipt) });
      assert.deepEqual(await port.loadTask(query.taskId), before);
      const hashes = dataHashes(root);
      assert.equal((await recoverDurableInterruptedPatchAttempt(port, query))?.status, 'uncertain-held');
      assert.deepEqual(dataHashes(root), hashes);
    } finally {
      cleanup(root);
    }
  });

  test('existing observed owner receipt requires reconciliation and is never relabeled uncertainty', async () => {
    const root = mkdtempSync(join(tmpdir(), 'uc04-interrupted-'));
    try {
      const { port, query, claim, attempt } = await fixture(root);
      const receipt = createPatchOutcomeReceipt(claim, attempt, createTestRepositoryAdmissionContextV02(), 'observed', `sha256:${'c'.repeat(64)}`);
      // Controlled persisted fixture: the owner's outcome/link commit preceded claim-status writes.
      const storage = new StatePortStore(port.store);
      await storage.writeJson(storage.statePath(query.taskId, `outcome-${receipt.receiptId}.json`), receipt);
      await storage.writeJson(storage.statePath(query.taskId, `link-outcome-${attempt.attemptId}.json`), {
        schemaVersion: 1,
        claimId: claim.claimId,
        attemptId: attempt.attemptId,
        receiptId: receipt.receiptId,
      });
      assert.equal((await port.readInterruptedAttempt(query))?.outcome.status, 'recorded-outcome');
      const before = dataHashes(root);
      const result = await recoverDurableInterruptedPatchAttempt(port, query);
      assert.equal(result?.status, 'reconciliation-required');
      assert.deepEqual(result?.observation.outcome, { status: 'recorded-outcome', receipt: structuredClone(receipt) });
      assert.deepEqual(dataHashes(root), before);
    } finally {
      cleanup(root);
    }
  });

  test('three PIDs retain one uncertainty after effect-before-record and recovery-commit-before-reply kills', { timeout: 35000 }, async t => {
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
      assert.equal(a.pid, barrier.pid);
      const query = {
        taskId: barrier.admission.taskId,
        runId: barrier.admission.runId,
        workspaceId: barrier.admission.workspaceId,
        claimId: barrier.claim.claimId,
        attemptId: barrier.attempt.attemptId,
        admission: barrier.admission,
      };
      const port = new DurableStatePortV02({ store: new DurableStore(join(root, 'store')), taskId: query.taskId });
      assert.equal(readFileSync(join(root, 'workspace', 'calculator.py'), 'utf8'), 'new\n');
      const begun = await port.readInterruptedAttempt(query);
      assert.ok(begun);
      assert.equal(begun.outcome.status, 'no-outcome');
      assert.deepEqual(begun.claim, barrier.claim);
      assert.deepEqual(begun.attempt, barrier.attempt);
      assert.equal(Object.keys(dataHashes(root)).filter(path => /[\\/]outcome-/.test(path)).length, 0);
      assert.equal(a.exitCode, null);
      assert.equal(a.kill('SIGKILL'), true);
      const [codeA, signalA] = await closedA;
      assert.ok(signalA === 'SIGKILL' || (process.platform === 'win32' && typeof codeA === 'number' && codeA !== 0));

      const b = launchChild('commit', root, query);
      children.push(b);
      const closedB = once(b, 'close');
      const committed = (await childMessage(b)) as { type: string; pid: number; outcome: string };
      assert.equal(committed.type, 'committed-before-reply');
      assert.equal(committed.outcome, 'uncertain');
      assert.equal(b.pid, committed.pid);
      const held = await port.readInterruptedAttempt(query);
      assert.ok(held);
      assert.equal(held.outcome.status, 'recorded-outcome');
      if (held.outcome.status !== 'recorded-outcome') assert.fail('committed uncertainty missing');
      assert.equal(held.outcome.receipt.outcome, 'uncertain');
      assert.deepEqual(held.task, begun.task);
      assert.deepEqual(held.claim.reservationRefs, begun.claim.reservationRefs);
      assert.equal(b.exitCode, null);
      const hashes = dataHashes(root);
      assert.equal(b.kill('SIGKILL'), true);
      const [codeB, signalB] = await closedB;
      assert.ok(signalB === 'SIGKILL' || (process.platform === 'win32' && typeof codeB === 'number' && codeB !== 0));

      const c = launchChild('restore', root, query);
      children.push(c);
      const closedC = once(c, 'close');
      const restored = (await childMessage(c)) as { type: string; pid: number; first: unknown; second: unknown; before: unknown; after: unknown };
      assert.equal(restored.type, 'restored');
      assert.equal(c.pid, restored.pid);
      assert.equal(new Set([process.pid, barrier.pid, committed.pid, restored.pid]).size, 4);
      assert.deepEqual(await closedC, [0, null]);
      assert.deepEqual(restored.first, { status: 'uncertain-held', observation: held });
      assert.deepEqual(restored.second, restored.first);
      assert.deepEqual(restored.before, hashes);
      assert.deepEqual(restored.after, hashes);
      assert.deepEqual(dataHashes(root), hashes);
      assert.equal(Object.keys(hashes).filter(path => /[\\/]outcome-/.test(path)).length, 1);
      assert.equal(held.task.budgetLedgers?.find(ledger => ledger.kind === 'repair')?.consumed, 1);
      assert.equal(held.task.repositoryRevisionDigest, barrier.admission.canonicalRevision);
      assert.equal(held.task.stateVersion, barrier.attempt.postBeginTaskStateVersion);
      await assertFreshClaimBlocked(port, root, barrier.admission);
      assert.equal(readFileSync(join(root, 'workspace', 'calculator.py'), 'utf8'), 'new\n');
      t.diagnostic(JSON.stringify({ tier: 'controlled', pids: [barrier.pid, committed.pid, restored.pid], claimId: query.claimId, attemptId: query.attemptId, hashes }));
    } finally {
      await Promise.all(
        children.map(async child => {
          if (child.exitCode === null && child.signalCode === null) {
            const closed = once(child, 'close');
            child.kill('SIGKILL');
            await closed;
          }
        }),
      );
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
  if (mode === 'commit' || mode === 'restore') {
    const port = new DurableStatePortV02({ store: new DurableStore(join(root, 'store')), taskId: query.taskId });
    if (mode === 'commit') {
      const record = port.recordOutcome.bind(port);
      port.recordOutcome = async receipt => {
        const result = await record(receipt);
        process.send?.({ type: 'committed-before-reply', pid: process.pid, outcome: result.outcome });
        await new Promise<never>(() => {
          setInterval(() => undefined, 1000);
        });
        return result;
      };
      await recoverDurableInterruptedPatchAttempt(port, query);
      throw new Error('Recovery unexpectedly passed commit barrier');
    }
    const before = dataHashes(root);
    const first = await recoverDurableInterruptedPatchAttempt(port, query);
    const second = await recoverDurableInterruptedPatchAttempt(port, query);
    process.send?.({ type: 'restored', pid: process.pid, first, second, before, after: dataHashes(root) });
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
