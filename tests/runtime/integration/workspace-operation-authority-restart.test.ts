/**
 * workspace-process-proof: an actual child commits real records through the public supplement and is
 * externally killed at the begin, freeze and successor cuts. A distinct fresh process then restores only
 * through validated reads and newly issued handles. State semantics only: no Docker or physical takeover.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  durableHashes,
  headPath,
  killLiveChild,
  launchChild,
  originPath,
  removeFixture,
  seedFixture,
  stopChild,
  type BarrierMessage,
  type Cut,
  type OwnedChild,
  type RestoredMessage,
  type Step,
} from '../support/uc03/workspace-operation-authority-child.ts';

interface Proof {
  readonly barrier: BarrierMessage;
  readonly raw: { readonly generation: number; readonly mode: string; readonly pending: string | null };
  readonly restored: RestoredMessage;
}

/** Kill at the cut, prove the old PID is gone, then restore in a distinct fresh process. */
async function crashAndRestore(cut: Cut): Promise<Proof> {
  const root = await seedFixture();
  const origin = readFileSync(originPath(root));
  const children: OwnedChild[] = [];
  try {
    const first = launchChild(['cut', root, cut]);
    children.push(first);
    const barrier = (await first.message) as BarrierMessage;
    assert.deepEqual([barrier.type, barrier.cut], ['barrier', cut], first.output());
    const death = await killLiveChild(first, barrier.pid);
    assert.throws(() => process.kill(barrier.pid, 0), { code: 'ESRCH' }, 'killed PID is no longer live');
    const head = JSON.parse(readFileSync(headPath(root), 'utf8')) as { content: { generation: number; mode: string; pending: { operationId: string } | null } };
    const raw = { generation: head.content.generation, mode: head.content.mode, pending: head.content.pending?.operationId ?? null };
    const before = durableHashes(root);
    const second = launchChild(['restore', root, cut, JSON.stringify(barrier)]);
    children.push(second);
    const restored = (await second.message) as RestoredMessage;
    assert.equal(restored.type, 'restored', second.output());
    assert.equal(restored.pid, second.child.pid);
    assert.notEqual(restored.pid, barrier.pid, 'restoration ran in a distinct fresh process');
    assert.deepEqual(await second.closed, { code: 0, signal: null }, second.output());
    assert.ok(Object.keys(before).length > 0);
    assert.deepEqual(readFileSync(originPath(root)), origin, 'the immutable owner record bytes survive cut and restore');
    console.log(`PROCESS-PROOF ${JSON.stringify({ cut, killedPid: barrier.pid, death, freshPid: restored.pid })}`);
    return { barrier, raw, restored };
  } finally {
    await Promise.allSettled(children.map(stopChild));
    removeFixture(root);
  }
}

function summary(steps: readonly Step[]): readonly string[] {
  return steps.map(step => `${step.label}:${step.status}${step.reason ? `:${step.reason}` : ''}${step.generation === null ? '' : `@${step.generation}/${step.mode}/${step.tail}`}`);
}

function refusalsUnchanged(steps: readonly Step[]): void {
  for (const step of steps) if (step.status === 'refused' || step.status === 'observed' || step.status === 'replayed') assert.equal(step.unchanged, true, `${step.label} wrote nothing`);
}

test('workspace-process-proof: killed after the committed begin, the fresh process holds the exact pending operation and cannot issue a successor', async () => {
  const { barrier, raw, restored } = await crashAndRestore('begin');
  assert.equal(raw.generation, 1);
  assert.equal(raw.mode, 'active');
  assert.ok(raw.pending, 'the begin committed a pending operation before the kill');
  assert.equal(barrier.operationId, null, 'the dead child never received its operation handle');
  assert.deepEqual(summary(restored.steps), [
    'read:observed@1/active/none',
    'forged-begin:refused:unauthentic-handle',
    'forged-end:refused:unauthentic-handle',
    'freeze:committed@1/freezing/none',
    'read:observed@1/freezing/none',
    'successor:refused:pending',
    'read:observed@1/freezing/none',
  ]);
  for (const step of restored.steps.filter(item => item.generation !== null)) assert.equal(step.pending, raw.pending, 'process death never cleared the exact pending operation');
  refusalsUnchanged(restored.steps);
});

test('workspace-process-proof: killed inside the committed freeze, the fresh process issues one new authentic recipient', async () => {
  const { raw, restored } = await crashAndRestore('freeze');
  assert.deepEqual(raw, { generation: 1, mode: 'freezing', pending: null });
  assert.deepEqual(summary(restored.steps), [
    'read:observed@1/freezing/none',
    'successor:committed@2/attached-held/none',
    'forged-begin:refused:unauthentic-handle',
    'activate:committed@2/active/none',
    'begin:committed',
    'end:committed@2/active/none',
    'read:observed@2/active/none',
  ]);
  refusalsUnchanged(restored.steps);
});

test('workspace-process-proof: killed between the transition record and head, the fresh process replays that exact transition once', async () => {
  const { barrier, raw, restored } = await crashAndRestore('transition');
  assert.deepEqual(raw, { generation: 1, mode: 'freezing', pending: null }, 'the head still names the predecessor');
  assert.equal(barrier.expected, 1);
  assert.deepEqual(summary(restored.steps), [
    'read:observed@1/freezing/transition',
    'successor-before-tail:refused:tail-unresolved',
    'freeze:committed@2/freezing/none',
    'successor-replay:replayed@2/freezing/none',
    'freeze-again:replayed@2/freezing/none',
    'read:observed@2/freezing/none',
    'successor-next:committed@3/attached-held/none',
    'forged-begin:refused:unauthentic-handle',
    'activate:committed@3/active/none',
    'begin:committed',
    'end:committed@3/active/none',
    'read:observed@3/active/none',
  ]);
  refusalsUnchanged(restored.steps);
});

test('workspace-process-proof: killed after the committed successor reply was lost, the fresh process replays without a second advance', async () => {
  const { barrier, raw, restored } = await crashAndRestore('commit');
  assert.deepEqual(raw, { generation: 2, mode: 'attached-held', pending: null });
  assert.equal(barrier.expected, 1);
  assert.deepEqual(summary(restored.steps), [
    'read:observed@2/attached-held/none',
    'successor-replay:replayed@2/attached-held/none',
    'freeze:committed@2/freezing/none',
    'read:observed@2/freezing/none',
    'successor-next:committed@3/attached-held/none',
    'forged-begin:refused:unauthentic-handle',
    'activate:committed@3/active/none',
    'begin:committed',
    'end:committed@3/active/none',
    'read:observed@3/active/none',
  ]);
  refusalsUnchanged(restored.steps);
});
