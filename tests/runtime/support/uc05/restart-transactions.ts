/** Concurrent pending mutations through independent real durable-store processes. */
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PolicyProfile } from '../../../../src/contracts/approvals/contracts.ts';
import { DurableApprovalStore } from '../../../../src/persistence/adapters/approval-store-adapter.ts';
import { DurableStore } from '../../../../src/persistence/store.ts';

export async function racePendingTransactions(
  root: string,
  profile: PolicyProfile,
  inputs: readonly unknown[],
): Promise<readonly { readonly pid: number; readonly outcome: string; readonly safe: unknown; readonly control: unknown }[]> {
  const children = inputs.map(() => fork(fileURLToPath(import.meta.url), ['race'], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], execArgv: [] }));
  const closed = children.map(child => once(child, 'close'));
  const deadline = Promise.withResolvers<never>();
  const timer = setTimeout(() => deadline.reject(new Error('Pending transaction contender timed out')), 15_000);
  const message = (child: (typeof children)[number], index: number) => {
    const close = closed[index];
    assert.ok(close);
    return Promise.race([
      once(child, 'message'),
      close.then(() => {
        throw new Error('Pending transaction contender closed before reporting');
      }),
      deadline.promise,
    ]);
  };
  const outcomes = children.map(message);
  for (const [index, child] of children.entries()) child.send({ root, profile, input: inputs[index] });
  try {
    const ready = await Promise.all(outcomes);
    for (const [index, messages] of ready.entries()) {
      const message: unknown = messages[0];
      assert.ok(message && typeof message === 'object' && 'ready' in message && message.ready === true);
      assert.equal(Reflect.get(message, 'pid'), children[index]?.pid);
    }
    const results = children.map(message);
    for (const child of children) child.send({ go: true });
    // Let both nonblocking attempts finish before retrying a busy loser against the committed winner.
    await Promise.all(results);
    const settled = children.map(message);
    for (const child of children) child.send({ settle: true });
    const returned = await Promise.all(settled);
    for (const close of closed) {
      const [code, signal] = await close;
      assert.equal(code, 0);
      assert.equal(signal, null);
    }
    return returned.map(messages => {
      const message: unknown = messages[0];
      assert.ok(message && typeof message === 'object' && 'outcome' in message && typeof message.outcome === 'string');
      const pid: unknown = Reflect.get(message, 'pid');
      assert.equal(typeof pid, 'number');
      return { pid: pid as number, outcome: message.outcome, safe: Reflect.get(message, 'safe'), control: Reflect.get(message, 'control') };
    });
  } finally {
    clearTimeout(timer);
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await Promise.allSettled(closed);
  }
}

if (process.argv[2] === 'race') {
  const [raw] = await once(process, 'message');
  const { root, profile, input } = raw as { root: string; profile: PolicyProfile; input: unknown };
  assert.ok(typeof root === 'string' && process.send);
  const durableStore = new DurableStore(join(root, 'state', 'store'));
  await durableStore.init();
  const store = new DurableApprovalStore({ storageDir: join(root, 'state', 'approvals'), durableStore, profile, provenance: 'real' });
  const go = once(process, 'message');
  process.send({ ready: true, pid: process.pid });
  await go;
  let result = store.createPendingAndPause(input);
  const settle = once(process, 'message');
  process.send({ outcome: result.safe.outcome, pid: process.pid });
  await settle;
  if (result.safe.outcome === 'unavailable') result = store.createPendingAndPause(input);
  process.send(
    { outcome: result.safe.outcome, pid: process.pid, safe: result.safe, control: store.readTaskControl(Reflect.get(Reflect.get(input as object, 'request') as object, 'taskId') as string) },
    error => {
      if (error) throw error;
      process.disconnect?.();
    },
  );
}
