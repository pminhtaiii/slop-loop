/** Owner task-lock coordination over the actual selected DurableStore and real OS processes. */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import test from 'node:test';
import { StatePortStore } from '../../../src/persistence/adapters/state-port-v02-storage.ts';
import { DurableStatePortV02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { authorityFor } from '../../../src/persistence/adapters/state-port-v02-admission.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { createTestExecutorIdentityV02 } from '../support/uc03/state-fixtures.ts';
import { fixture, queryFor } from '../support/uc03/provider-reservation-restart-child.ts';

const TASK = 'task-lock-recovery';
const BUSY = /Resource uc03v02-task-lock-recovery is busy \/ already locked/;
const OLD = new Date('2001-01-01T00:00:00Z');

function makeRoot(): string {
  return mkdtempSync(join(tmpdir(), 'uc04-lock-recovery-'));
}

function cleanup(root: string): void {
  const target = realpathSync(root);
  const within = relative(realpathSync(tmpdir()), target);
  assert.ok(within && !within.startsWith('..') && !within.includes(':'));
  assert.ok(basename(target).startsWith('uc04-lock-recovery-'));
  rmSync(target, { recursive: true, force: true });
}

async function openStore(root: string): Promise<{ readonly store: DurableStore; readonly storage: StatePortStore }> {
  const store = new DurableStore(root);
  await store.init();
  mkdirSync(store.lockDir, { recursive: true });
  return { store, storage: new StatePortStore(store, TASK) };
}

function lockPath(store: DurableStore, resource = `uc03v02-${TASK}`): string {
  return join(store.lockDir, `${resource}.lock`);
}

/** Plants a lock record with an old mtime, so only identity (never age) can justify reclaiming it. */
function plant(path: string, content: string): Buffer {
  writeFileSync(path, content);
  utimesSync(path, OLD, OLD);
  return readFileSync(path);
}

function sleeper(): ChildProcess {
  return spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode === null && child.signalCode === null) {
    const closed = once(child, 'close');
    child.kill('SIGKILL');
    await closed;
  }
}

/** A real PID observed alive, then awaited dead (Windows and POSIX alike). */
async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore', windowsHide: true });
  const closed = once(child, 'close');
  assert.ok(child.pid);
  await closed;
  return child.pid;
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

test('a known live owner stays excluded despite an old timestamp until its actual death', async () => {
  const root = makeRoot();
  const live = sleeper();
  try {
    const { store, storage } = await openStore(root);
    assert.ok(live.pid);
    const path = lockPath(store);
    const planted = plant(path, JSON.stringify({ pid: live.pid, token: 'live-owner', createdAt: 0 }));
    let ran = 0;
    const started = Date.now();
    await assert.rejects(
      storage.locked(TASK, async () => {
        ran += 1;
      }),
      BUSY,
    );
    assert.ok(Date.now() - started < 10_000, 'contention is finite');
    assert.equal(ran, 0, 'busy never runs the operation');
    assert.deepEqual(readFileSync(path), planted, 'a live owner lock is never displaced');
    await stop(live);
    const result = await storage.locked(TASK, async () => {
      ran += 1;
      const held = JSON.parse(readFileSync(path, 'utf8')) as { pid: number; token: string };
      assert.equal(held.pid, process.pid);
      assert.notEqual(held.token, 'live-owner');
      return 'recovered';
    });
    assert.equal(result, 'recovered');
    assert.equal(ran, 1);
    assert.equal(existsSync(path), false, 'the recovering owner releases its own lock');
  } finally {
    await stop(live);
    cleanup(root);
  }
});

test('only the validated dead owner lock of this task is reclaimed; other resource keys are untouched', async () => {
  const root = makeRoot();
  try {
    const { store, storage } = await openStore(root);
    const pid = await deadPid();
    const dead = JSON.stringify({ pid, token: 'dead-owner', createdAt: Date.now() });
    const path = lockPath(store);
    plant(path, dead);
    const others = ['uc03v02-another-task', `jnl-${TASK}`, `working-copy-${TASK}`].map(resource => {
      const other = lockPath(store, resource);
      return { other, bytes: plant(other, dead) };
    });
    let ran = 0;
    await storage.locked(TASK, async () => {
      ran += 1;
      const held = JSON.parse(readFileSync(path, 'utf8')) as { pid: number; token: string };
      assert.equal(held.pid, process.pid);
      assert.notEqual(held.token, 'dead-owner');
    });
    assert.equal(ran, 1);
    assert.equal(existsSync(path), false);
    for (const { other, bytes } of others) assert.deepEqual(readFileSync(other), bytes, other);
  } finally {
    cleanup(root);
  }
});

test('same-process, malformed and unidentifiable locks fail closed regardless of age', async () => {
  const root = makeRoot();
  try {
    const { store } = await openStore(root);
    const pid = await deadPid();
    const cases = [
      JSON.stringify({ pid: process.pid, token: 'same-process', createdAt: 0 }),
      '',
      '{',
      'null',
      JSON.stringify({ token: 'no-pid', createdAt: 0 }),
      JSON.stringify({ pid: 0, token: 'zero', createdAt: 0 }),
      JSON.stringify({ pid: -1, token: 'negative', createdAt: 0 }),
      JSON.stringify({ pid: 1.5, token: 'fraction', createdAt: 0 }),
      JSON.stringify({ pid: String(pid), token: 'string-pid', createdAt: 0 }),
      JSON.stringify({ pid, createdAt: 0 }),
      JSON.stringify({ pid, token: '', createdAt: 0 }),
    ];
    // One task per case, contended concurrently, so each waits its full bound without serial delay.
    await Promise.all(
      cases.map(async (content, index) => {
        const taskId = `${TASK}-${index}`;
        const path = lockPath(store, `uc03v02-${taskId}`);
        const planted = plant(path, content);
        let ran = 0;
        await assert.rejects(
          new StatePortStore(store, taskId).locked(taskId, async () => {
            ran += 1;
          }),
          new RegExp(`Resource uc03v02-${taskId} is busy / already locked`),
          content,
        );
        assert.equal(ran, 0, content);
        assert.deepEqual(readFileSync(path), planted, content);
      }),
    );
  } finally {
    cleanup(root);
  }
});

test('in-process contention completes within the bound; nested holders and operation errors are never retried', async () => {
  const root = makeRoot();
  try {
    const { storage } = await openStore(root);
    let active = 0;
    let peak = 0;
    const entered: string[] = [];
    const hold = (name: string): Promise<void> =>
      storage.locked(TASK, async () => {
        active += 1;
        peak = Math.max(peak, active);
        entered.push(name);
        await new Promise(resolve => setTimeout(resolve, 100));
        active -= 1;
      });
    // Either caller may win; the loser waits within the bound instead of failing immediately.
    await Promise.all([hold('a'), hold('b')]);
    assert.deepEqual([...entered].sort(), ['a', 'b']);
    assert.equal(peak, 1, 'contenders never overlap inside the lock');

    let inner = 0;
    await storage.locked(TASK, async () => {
      await assert.rejects(
        storage.locked(TASK, async () => {
          inner += 1;
        }),
        BUSY,
      );
    });
    assert.equal(inner, 0);

    let calls = 0;
    const lookalike = new Error(`Resource uc03v02-${TASK} is busy / already locked.`);
    await assert.rejects(
      storage.locked(TASK, async () => {
        calls += 1;
        throw lookalike;
      }),
      error => error === lookalike,
    );
    assert.equal(calls, 1, 'an operation that started is never rerun');
  } finally {
    cleanup(root);
  }
});

test('actual owner E1 recovers a dead lock with zero data writes, but refuses busy behind a live owner', async () => {
  const root = makeRoot();
  const live = sleeper();
  try {
    const facts = fixture('coder');
    const store = new DurableStore(root);
    await store.init();
    const port = new DurableStatePortV02({
      store,
      taskId: facts.state.taskId,
      initialControl: { controlVersion: facts.admission.expectedControlVersion, epoch: facts.admission.expectedEpoch, activeAuthorityRef: authorityFor(facts.admission) },
    });
    await port.transition(facts.state, 0);
    const claim = await port.claim(facts.admission);
    await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: facts.admission.requestContentDigest }));
    const query = queryFor(facts);
    const expected = await port.readInterruptedAttempt(query);
    assert.ok(expected);
    const before = dataHashes(root);
    mkdirSync(store.lockDir, { recursive: true });
    const path = lockPath(store, `uc03v02-${facts.state.taskId}`);
    assert.ok(live.pid);
    const planted = plant(path, JSON.stringify({ pid: live.pid, token: 'live-owner', createdAt: 0 }));
    await assert.rejects(port.readInterruptedAttempt(query), /busy \/ already locked/);
    assert.deepEqual(readFileSync(path), planted);
    assert.deepEqual(dataHashes(root), before);
    plant(path, JSON.stringify({ pid: await deadPid(), token: 'dead-owner', createdAt: 0 }));
    assert.deepEqual(await port.readInterruptedAttempt(query), expected);
    assert.equal(existsSync(path), false);
    assert.deepEqual(dataHashes(root), before, 'lock recovery adds no task, claim, attempt, ledger or control write');
  } finally {
    await stop(live);
    cleanup(root);
  }
});
