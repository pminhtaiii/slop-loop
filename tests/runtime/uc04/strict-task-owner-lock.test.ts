/** Strict adapter-owned task lock: guarded dead-owner reaping over the actual selected DurableStore and real OS processes. */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import test from 'node:test';
import { StatePortStore } from '../../../src/persistence/adapters/state-port-v02-storage.ts';
import { withStrictTaskLock } from '../../../src/persistence/adapters/state-port-v02-task-lock.ts';
import { DurableStore } from '../../../src/persistence/store.ts';

const OLD = new Date('2001-01-01T00:00:00Z');
/** Recovery guard resources: `uc03v02-reap-` + sha256(`uc03v02-<task>`), computed independently of the source. */
const GUARD: Readonly<Record<string, string>> = {
  'strict-swap-0': 'da986e37909c1f552f14e43609365e7fdde2f7243f664e9ae4d0d602158c0ccb',
  'strict-swap-1': 'c49c90a16a39bd7ad46c97012cf9810024f8349420af0a98009433eb902009b9',
  'strict-swap-2': '3801bd4e99f22880a2a8c5a389a1d9a0f5bbfd13a0d2c58ebccc80b08480b268',
  'strict-swap-3': '1b3300288472064ee017fedd3d04288abfeb23ae822cd2e1c95260312c3a4c8c',
  'strict-swap-4': '903a6cb2fb78e97ee6fdbcc4d371cd65e9bd65e353bf197f68cc99cc1421fbf8',
  'strict-swap-5': '8e6e1c10f5ed8fbec305eee127fa7078c70640c112ca9e5cf6fbb88673bae563',
  'strict-guard-0': '71ff018fd1f445756469e53c404c0636c7193f8076624f8071e12e28c6c6e05c',
  'strict-guard-1': '0349f8a83b413bec39bcf5b339aac750e13c2cac8b39601aaddb21ab6e7922f2',
  'strict-guard-2': 'fbabe6049a5b1a96fbac42a2ca96fab2c3b52c5fe8f427eea94fe9f65db158fa',
  'strict-guard-3': '7532709572c6d145542e13539b1b2973d0af04a4143773243d0d66fcd17501fd',
};

function makeRoot(): string {
  return mkdtempSync(join(tmpdir(), 'uc04-strict-lock-'));
}

function cleanup(root: string): void {
  const target = realpathSync(root);
  const within = relative(realpathSync(tmpdir()), target);
  assert.ok(within && !within.startsWith('..') && !within.includes(':'));
  assert.ok(basename(target).startsWith('uc04-strict-lock-'));
  rmSync(target, { recursive: true, force: true });
}

async function openStore(root: string): Promise<DurableStore> {
  const store = new DurableStore(root);
  await store.init();
  mkdirSync(store.lockDir, { recursive: true });
  return store;
}

function taskLock(store: DurableStore, task: string): string {
  return join(store.lockDir, `uc03v02-${task}.lock`);
}

function guardLock(store: DurableStore, task: string): string {
  const digest = GUARD[task];
  assert.ok(digest, task);
  return join(store.lockDir, `uc03v02-reap-${digest}.lock`);
}

function busy(task: string): RegExp {
  return new RegExp(`Resource uc03v02-${task} is busy / already locked`);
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

/** A real PID observed alive, then awaited dead. */
async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore', windowsHide: true });
  const closed = once(child, 'close');
  assert.ok(child.pid);
  await closed;
  return child.pid;
}

const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

test('a validated dead lock replaced before the guarded re-read is never reaped; an unchanged one is reclaimed once', async () => {
  const root = makeRoot();
  const live = sleeper();
  const guardOwner = sleeper();
  try {
    const store = await openStore(root);
    assert.ok(live.pid && guardOwner.pid);
    const pid = await deadPid();
    const original = JSON.stringify({ pid, token: 'dead-owner', createdAt: 0 });
    const swaps: readonly (string | null)[] = [
      JSON.stringify({ pid: 0, token: 'dead-owner', createdAt: 0 }),
      JSON.stringify({ pid: -1, token: 'dead-owner', createdAt: 0 }),
      JSON.stringify({ pid: 1.5, token: 'dead-owner', createdAt: 0 }),
      JSON.stringify({ pid, createdAt: 0 }),
      JSON.stringify({ pid: live.pid, token: 'live-owner', createdAt: 0 }),
      null, // control: the validated dead owner is still there when the guard frees
    ];
    const other = join(store.lockDir, 'uc03v02-another-task.lock');
    const otherBytes = plant(other, original);
    await Promise.all(
      swaps.map(async (swap, index) => {
        const task = `strict-swap-${index}`;
        const path = taskLock(store, task);
        const guard = guardLock(store, task);
        plant(path, original);
        // A live cooperating reaper holds the guard while the caller validates and waits.
        plant(guard, JSON.stringify({ pid: guardOwner.pid, token: 'guard-holder', createdAt: 0 }));
        let ran = 0;
        const pending = new StatePortStore(store, task).locked(task, async () => {
          ran += 1;
          const held = JSON.parse(readFileSync(path, 'utf8')) as { pid: number; token: string };
          assert.equal(held.pid, process.pid);
          return 'recovered';
        });
        const settled = pending.then(
          value => ({ value }),
          (error: unknown) => ({ error }),
        );
        await pause(250);
        assert.equal(ran, 0, 'no operation while the guard is held');
        const swapped = swap === null ? readFileSync(path) : plant(path, swap);
        unlinkSync(guard);
        const outcome = await settled;
        if (swap === null) {
          assert.deepEqual(outcome, { value: 'recovered' });
          assert.equal(ran, 1, 'recovered exactly once');
          assert.equal(existsSync(path), false);
        } else {
          assert.ok('error' in outcome && outcome.error instanceof Error, swap);
          assert.match(outcome.error.message, busy(task), swap);
          assert.equal(ran, 0, swap);
          assert.deepEqual(readFileSync(path), swapped, `substituted lock bytes unchanged: ${swap}`);
        }
        assert.equal(existsSync(guard), false, 'no recovery guard is left behind');
      }),
    );
    assert.deepEqual(readFileSync(other), otherBytes, 'other resource keys are untouched');
  } finally {
    await stop(live);
    await stop(guardOwner);
    cleanup(root);
  }
});

test('an existing recovery guard is never stolen on age, owner death or malformed content', async () => {
  const root = makeRoot();
  try {
    const store = await openStore(root);
    const pid = await deadPid();
    const guards = [JSON.stringify({ pid: await deadPid(), token: 'orphaned-reaper', createdAt: 0 }), '{', '', JSON.stringify({ pid: await deadPid(), createdAt: 0 })];
    await Promise.all(
      guards.map(async (content, index) => {
        const task = `strict-guard-${index}`;
        const path = taskLock(store, task);
        const guard = guardLock(store, task);
        const planted = plant(path, JSON.stringify({ pid, token: 'dead-owner', createdAt: 0 }));
        const guardBytes = plant(guard, content);
        let ran = 0;
        const started = Date.now();
        await assert.rejects(
          withStrictTaskLock(store, task, async () => {
            ran += 1;
          }),
          busy(task),
          content,
        );
        assert.ok(Date.now() - started < 10_000, 'the orphaned-guard limitation stays finite');
        assert.equal(ran, 0, content);
        assert.deepEqual(readFileSync(path), planted, content);
        assert.deepEqual(readFileSync(guard), guardBytes, content);
      }),
    );
  } finally {
    cleanup(root);
  }
});

test('both task-lock entry points keep a live owner with an old timestamp and never rerun a started operation', async () => {
  const root = makeRoot();
  const live = sleeper();
  try {
    const store = await openStore(root);
    assert.ok(live.pid);
    const task = 'strict-guard-0';
    const path = taskLock(store, task);
    const planted = plant(path, JSON.stringify({ pid: live.pid, token: 'live-owner', createdAt: 0 }));
    const storage = new StatePortStore(store, task);
    for (const enter of [(op: () => Promise<void>): Promise<void> => storage.locked(task, op), (op: () => Promise<void>): Promise<void> => withStrictTaskLock(store, task, op)]) {
      let ran = 0;
      await assert.rejects(
        enter(async () => {
          ran += 1;
        }),
        busy(task),
      );
      assert.equal(ran, 0);
      assert.deepEqual(readFileSync(path), planted, 'a live owner lock is never displaced');
      assert.equal(existsSync(guardLock(store, task)), false, 'a live owner never reaches the guard');
    }

    // After recovering an actually dead owner, an operation throwing busy-lookalike text is not rerun.
    plant(path, JSON.stringify({ pid: await deadPid(), token: 'dead-owner', createdAt: 0 }));
    let calls = 0;
    const lookalike = new Error(`Resource uc03v02-${task} is busy / already locked.`);
    await assert.rejects(
      storage.locked(task, async () => {
        calls += 1;
        throw lookalike;
      }),
      error => error === lookalike,
    );
    assert.equal(calls, 1, 'an operation that started is never rerun');
    assert.equal(existsSync(path), false);
  } finally {
    await stop(live);
    cleanup(root);
  }
});
