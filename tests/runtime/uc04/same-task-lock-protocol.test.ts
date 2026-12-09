/** Real processes challenge stale reaper observations through the public owner entry points. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fork, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { computeCanonicalSha256, type FixPlan } from '../../../src/contracts/foundation/uc03.ts';
import type { GuardedReadControlObservation } from '../../../src/foundation/guarded-read-capability.ts';
import { createMaterialReplanPort } from '../../../src/persistence/adapters/material-replan-port.ts';
import { createStateReadFence } from '../../../src/persistence/adapters/state-port-v02-read-fence.ts';
import { StatePortStore } from '../../../src/persistence/adapters/state-port-v02-storage.ts';
import { DurableStatePortV02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { DurableStore } from '../../../src/persistence/store.ts';

type Role = 'read-fence' | 'material-replan';
const taskId = 'shared-protocol-task';
const resource = `uc03v02-${taskId}`;
const childMode = process.argv.includes('--same-task-lock-child');

function durableBytes(root: string): Record<string, string> {
  const result: Record<string, string> = {};
  const visit = (directory: string, prefix = ''): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!prefix && entry.name === 'locks') continue;
      const name = `${prefix}/${entry.name}`;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path, name);
      else result[name] = createHash('sha256').update(readFileSync(path)).digest('hex');
    }
  };
  visit(root);
  return result;
}

function receive(child: ChildProcess): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('IPC deadline')), 8_000);
    const message = (value: unknown): void => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) finish(new Error('invalid IPC'));
      else finish(undefined, value as Record<string, unknown>);
    };
    const exited = (): void => finish(new Error('child exited before observation'));
    const failed = (error: Error): void => finish(error);
    const finish = (error?: Error, value?: Record<string, unknown>): void => {
      clearTimeout(timer);
      child.off('message', message);
      child.off('exit', exited);
      child.off('error', failed);
      if (error) reject(error);
      else resolve(value ?? {});
    };
    child.once('message', message);
    child.once('exit', exited);
    child.once('error', failed);
  });
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const closed = once(child, 'close');
  child.kill('SIGKILL');
  await closed;
}

async function runEntry(store: DurableStore, role: Role): Promise<unknown> {
  const port = new DurableStatePortV02({ store });
  if (role === 'read-fence') {
    const owner = createStateReadFence(port, { taskId, workspaceId: 'workspace-shared', repositoryId: 'repository-shared' });
    const observation: GuardedReadControlObservation = {
      taskId,
      workspaceId: 'workspace-shared',
      repositoryId: 'repository-shared',
      revisionDigest: `sha256:${'a'.repeat(64)}`,
      controlVersion: 1,
      mode: 'runnable',
      holdRef: null,
      fencingGeneration: 1,
      policyDigest: `sha256:${'b'.repeat(64)}`,
      readAllowed: true,
    };
    return owner.fenceReadControl(observation);
  }
  const plan: FixPlan = {
    planVersion: 2,
    diagnosis: 'Controlled missing task',
    suspectedCauseLocations: ['calc.py:1'],
    evidenceRefs: ['evidence-controlled'],
    strategy: 'Keep the existing result',
    scopedChanges: ['calc.py'],
    checkSetDigest: `sha256:${'c'.repeat(64)}`,
    baselineRef: `sha256:${'a'.repeat(64)}`,
    strategyDigest: computeCanonicalSha256('Keep the existing result'),
  };
  return createMaterialReplanPort({ state: port, verifyDirection: () => true }).accept({
    taskId,
    runId: 'run-shared',
    workspaceId: 'workspace-shared',
    repositoryId: 'repository-shared',
    configurationId: 'config-shared',
    configurationVersion: '1',
    proposalId: 'proposal-shared',
    candidatePlan: plan,
    candidatePlanDigest: computeCanonicalSha256(plan),
    priorPlanVersion: 1,
    priorStateVersion: 1,
    priorReplanCount: 0,
    expectedNextReplanCount: 1,
    direction: {
      directive: 'revise',
      taskId,
      workspaceId: 'workspace-shared',
      repositoryRevisionDigest: plan.baselineRef,
      stateVersion: 1,
      planVersion: 1,
      rejectedDecisionId: 'decision-shared',
      strategyDigest: plan.strategyDigest,
    },
  });
}

if (childMode) {
  const [root, role] = process.argv.slice(process.argv.indexOf('--same-task-lock-child') + 1);
  assert.ok(root && (role === 'read-fence' || role === 'material-replan'));
  const store = new DurableStore(root);
  await store.init();
  // A generic reaper on this resource is the regression, even if its caller catches the error.
  store.withLockRetry = () => {
    throw new Error('LEGACY_TASK_REAPER');
  };
  const locked = store.withLock.bind(store);
  let paused = false;
  store.withLock = async <T>(id: string, operation: () => Promise<T>): Promise<T> => {
    if (!paused && id.startsWith('uc03v02-reap-')) {
      paused = true;
      const resumed = new Promise<void>(resolve =>
        process.once('message', value => {
          assert.equal(value, 'resume');
          resolve();
        }),
      );
      process.send?.({ stage: 'dead-owner-observed', pid: process.pid });
      await resumed;
    }
    return locked(id, operation);
  };
  try {
    process.send?.({ stage: 'completed', result: await runEntry(store, role), paused });
  } catch (error) {
    process.send?.({ stage: 'completed', error: error instanceof Error ? error.message : 'unknown', paused });
  }
  process.disconnect();
} else {
  for (const role of ['read-fence', 'material-replan'] as const) {
    test(`${role} cannot reap a replacement live owner after observing the dead predecessor`, async () => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'uc04-shared-protocol-')));
      const store = new DurableStore(root);
      await store.init();
      const before = durableBytes(root);
      const dead = spawn(process.execPath, ['-e', ''], { stdio: 'ignore', windowsHide: true });
      await once(dead, 'close');
      assert.ok(dead.pid && dead.pid !== process.pid);
      const lockPath = join(store.lockDir, `${resource}.lock`);
      writeFileSync(lockPath, JSON.stringify({ pid: dead.pid, token: 'dead-predecessor', createdAt: 0 }));
      const child = fork(fileURLToPath(import.meta.url), ['--same-task-lock-child', root, role], {
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        windowsHide: true,
      });
      let release: (() => void) | undefined;
      let held: Promise<void> | undefined;
      try {
        const observed = await receive(child);
        assert.equal(observed.stage, 'dead-owner-observed', JSON.stringify(observed));
        assert.equal(observed.pid, child.pid);
        assert.notEqual(child.pid, process.pid);
        const childPid = child.pid;
        assert.ok(childPid);
        assert.doesNotThrow(() => process.kill(childPid, 0));
        let entered!: () => void;
        const enteredPromise = new Promise<void>(resolve => {
          entered = resolve;
        });
        const released = new Promise<void>(resolve => {
          release = resolve;
        });
        held = new StatePortStore(store, taskId).locked(taskId, async () => {
          entered();
          await released;
        });
        await Promise.race([
          enteredPromise,
          held.then(() => {
            throw new Error('owner completed before barrier');
          }),
        ]);
        const liveBytes = readFileSync(lockPath);
        assert.equal(JSON.parse(liveBytes.toString()).pid, process.pid);
        const result = receive(child);
        child.send('resume');
        const reply = await result;
        assert.equal(reply.stage, 'completed');
        assert.equal(reply.paused, true);
        if (role === 'read-fence') assert.match(String(reply.error), /busy \/ already locked/u);
        else assert.deepEqual(reply.result, { outcome: 'denied', reason: 'transaction-unavailable' });
        assert.deepEqual(readFileSync(lockPath), liveBytes, 'contender cannot unlink or replace the live owner');
        assert.deepEqual(durableBytes(root), before, 'blocked public calls add no durable effects');
        assert.ok(release);
        release();
        await held;
        await stop(child);
        // Without contention the actual callback completes, distinguishing the lock refusal from universal denial.
        store.withLockRetry = () => {
          throw new Error('LEGACY_TASK_REAPER');
        };
        assert.deepEqual(await runEntry(store, role), role === 'read-fence' ? null : { outcome: 'denied', reason: 'task-not-found' });
        assert.deepEqual(durableBytes(root), before, 'uncontended missing-task controls add no durable effects');
      } finally {
        release?.();
        await held;
        await stop(child);
        assert.equal(dirname(realpathSync(root)), realpathSync(tmpdir()));
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
}
