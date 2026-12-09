/** Public selected-workspace supplement over an actual DurableStore; outcomes and durable bytes are asserted separately. */
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import {
  activateWorkspaceRecipient,
  beginWorkspaceOperation,
  endWorkspaceOperation,
  freezeWorkspaceAuthority,
  initializeWorkspaceAuthority,
  issueWorkspaceSuccessor,
  readWorkspaceAuthority,
  type WorkspaceAuthorityBinding,
  type WorkspaceAuthorityView,
  type WorkspaceOperationHandle,
  type WorkspaceRecipientHandle,
} from '../../../src/persistence/adapters/workspace-operation-authority.ts';
import { StatePortStore } from '../../../src/persistence/adapters/state-port-v02-storage.ts';
import type { DurableStore } from '../../../src/persistence/store.ts';
import { BINDING, durableHashes, headPath, openStore, originPath, REQUEST, removeFixture, seedFixture, TERMINAL, workspaceRecordPath } from '../support/uc03/workspace-operation-authority-child.ts';

interface Outcome {
  readonly status: string;
  readonly reason?: string;
}

function expectStatus<T extends Outcome, S extends T['status']>(result: T, status: S): T & { readonly status: S } {
  assert.equal(result.status, status, JSON.stringify(result));
  return result as T & { readonly status: S };
}

function refused(result: Outcome, reason: string): void {
  assert.deepEqual(result, { status: 'refused', reason });
}

async function view(store: DurableStore, binding: WorkspaceAuthorityBinding = BINDING): Promise<WorkspaceAuthorityView> {
  return expectStatus(await readWorkspaceAuthority(store, binding), 'observed').view;
}

/** The view without its opaque recipient id, which is checked for shape only. */
async function facts(store: DurableStore): Promise<Omit<WorkspaceAuthorityView, 'recipient'>> {
  const { recipient, ...rest } = await view(store);
  assert.match(recipient, /^recipient-[0-9a-f-]{36}$/u);
  return rest;
}

const successorRequest = (expected: number, evidenceDigest: string = TERMINAL.evidenceDigest) => ({ expected, evidenceDigest });

async function initialized(root: string): Promise<{ store: DurableStore; handle: WorkspaceRecipientHandle }> {
  const store = openStore(root);
  return { store, handle: expectStatus(await initializeWorkspaceAuthority(store, BINDING), 'committed').handle };
}

/** Throws after the named real record commits: a lost reply, or a torn tail when more records were due. */
async function lostReplyAfter<T>(prefix: string, operation: () => Promise<T>): Promise<T> {
  const write = StatePortStore.prototype.writeJson;
  StatePortStore.prototype.writeJson = async function (path, value) {
    await write.call(this, path, value);
    if (path.split(/[\\/]/u).at(-1)?.startsWith(prefix)) throw new Error('simulated lost reply after committed write');
  };
  try {
    return await operation();
  } finally {
    StatePortStore.prototype.writeJson = write;
  }
}

/** Every listed refusal leaves the complete durable tree byte-identical. */
async function refusesUnchanged(root: string, cases: readonly (readonly [() => Promise<Outcome>, string])[]): Promise<void> {
  const before = durableHashes(root);
  for (const [call, reason] of cases) refused(await call(), reason);
  assert.deepEqual(durableHashes(root), before);
}

function fixtureTest(name: string, body: (root: string) => Promise<void>): void {
  test(name, async () => {
    const root = await seedFixture();
    try {
      await body(root);
    } finally {
      removeFixture(root);
    }
  });
}

fixtureTest('workspace-exact-operation: one exact operation per current handle; terminal record precedes head clearance; exact end replays', async root => {
  const { store, handle } = await initialized(root);
  assert.deepEqual(await facts(store), { generation: 1, revision: 1, mode: 'active', pending: null, lastTransition: null, tail: 'none' });
  const begun = expectStatus(await beginWorkspaceOperation(handle, REQUEST), 'committed').operation;
  const pending = { operationId: begun.operationId, kind: REQUEST.kind, payloadDigest: REQUEST.payloadDigest, resources: [...REQUEST.resources], generation: 1 };
  assert.deepEqual((await view(store)).pending, pending);
  await refusesUnchanged(root, [
    [() => beginWorkspaceOperation(handle, REQUEST), 'pending'],
    [() => endWorkspaceOperation(begun, { ...TERMINAL, evidenceDigest: 'not-a-digest' }), 'invalid-input'],
    [() => beginWorkspaceOperation(handle, { ...REQUEST, resources: ['vol-foreign'] }), 'invalid-input'],
  ]);
  expectStatus(await endWorkspaceOperation(begun, TERMINAL), 'committed');
  const record = JSON.parse(readFileSync(workspaceRecordPath(root, `workspace-operation-${begun.operationId}.json`), 'utf8')) as { protocol: string; content: unknown };
  assert.deepEqual([record.protocol, record.content], ['selected-workspace-recovery/1', { operation: pending, terminal: TERMINAL }], 'the exact terminal record is durable');
  assert.deepEqual(await facts(store), { generation: 1, revision: 3, mode: 'active', pending: null, lastTransition: null, tail: 'none' });
  const settled = durableHashes(root);
  expectStatus(await endWorkspaceOperation(begun, TERMINAL), 'replayed');
  assert.deepEqual(durableHashes(root), settled, 'exact end replay writes nothing');
  await refusesUnchanged(root, [
    [() => endWorkspaceOperation(begun, { ...TERMINAL, status: 'failed' }), 'conflict'],
    [() => initializeWorkspaceAuthority(store, BINDING), 'exists'],
  ]);
});

fixtureTest('workspace-exact-operation: sparse resource arrays refuse without durable writes', async root => {
  const { store, handle } = await initialized(root);
  await refusesUnchanged(root, [[() => beginWorkspaceOperation(handle, { ...REQUEST, resources: new Array<string>(1) }), 'invalid-input']]);
  assert.equal((await view(store)).pending, null);
});

fixtureTest('workspace-exact-operation: begin snapshots validated resources before waiting for its task lock', async root => {
  const { store, handle } = await initialized(root);
  const request = { ...REQUEST, resources: [...REQUEST.resources] };
  const begun = beginWorkspaceOperation(handle, request);
  request.resources[0] = 'vol-foreign';
  expectStatus(await begun, 'committed');
  assert.deepEqual((await view(store)).pending?.resources, REQUEST.resources);
});

fixtureTest('workspace-exact-operation: copied, reconstructed, foreign and invalid inputs refuse without writes or invented authority', async root => {
  const { store, handle } = await initialized(root);
  const begun = expectStatus(await beginWorkspaceOperation(handle, REQUEST), 'committed').operation;
  const forgedRecipient = JSON.parse(JSON.stringify(handle)) as WorkspaceRecipientHandle;
  const forgedOperation = { ...begun } as WorkspaceOperationHandle;
  assert.deepEqual(forgedRecipient, handle, 'the copy carries every visible field');
  assert.ok(Object.isFrozen(handle) && Object.isFrozen(begun), 'issued handles are immutable');
  const foreign = { ...BINDING, criteria: computeCanonicalSha256('other criteria') };
  await refusesUnchanged(root, [
    [() => beginWorkspaceOperation(forgedRecipient, REQUEST), 'unauthentic-handle'],
    [() => beginWorkspaceOperation(structuredClone(handle), REQUEST), 'unauthentic-handle'],
    [() => endWorkspaceOperation(forgedOperation, TERMINAL), 'unauthentic-handle'],
    [() => beginWorkspaceOperation(begun as unknown as WorkspaceRecipientHandle, REQUEST), 'unauthentic-handle'],
    [() => endWorkspaceOperation(handle as unknown as WorkspaceOperationHandle, TERMINAL), 'unauthentic-handle'],
    [() => readWorkspaceAuthority(store, foreign), 'foreign'],
    [() => freezeWorkspaceAuthority(store, foreign), 'foreign'],
    [() => issueWorkspaceSuccessor(store, foreign, successorRequest(1)), 'foreign'],
    [() => readWorkspaceAuthority(store, { ...BINDING, resources: { repoVolumeId: 'vol-other', scratchVolumeId: BINDING.resources['scratchVolumeId'] ?? '' } }), 'foreign'],
    [() => readWorkspaceAuthority(store, { ...BINDING, extra: true } as WorkspaceAuthorityBinding), 'invalid-input'],
    [() => readWorkspaceAuthority(store, { ...BINDING, taskId: '../escape' }), 'invalid-input'],
    [() => freezeWorkspaceAuthority(store, null as unknown as WorkspaceAuthorityBinding), 'invalid-input'],
    [() => issueWorkspaceSuccessor(store, BINDING, successorRequest(1.5)), 'invalid-input'],
    [() => issueWorkspaceSuccessor(store, BINDING, successorRequest(1, 'not-a-digest')), 'invalid-input'],
  ]);
  // A different selected store holding the same origin bytes is a foreign authority for this handle's records.
  const other = await seedFixture();
  try {
    const otherStore = openStore(other);
    refused(await readWorkspaceAuthority(otherStore, BINDING), 'absent');
    writeFileSync(headPath(other), readFileSync(headPath(root)));
    refused(await readWorkspaceAuthority(otherStore, BINDING), 'foreign');
  } finally {
    removeFixture(other);
  }
  assert.equal((await view(store)).pending?.operationId, begun.operationId, 'refusals never cleared the pending operation');
});

fixtureTest('workspace-exact-operation: malformed, torn, orphaned and origin-less state fails closed and is never idle', async root => {
  const store = openStore(root);
  writeFileSync(workspaceRecordPath(root, 'workspace-operation-op-orphan.json'), '{}');
  await refusesUnchanged(root, [
    [() => readWorkspaceAuthority(store, BINDING), 'corrupt'],
    [() => initializeWorkspaceAuthority(store, BINDING), 'corrupt'],
  ]);
  rmSync(workspaceRecordPath(root, 'workspace-operation-op-orphan.json'));
  const { handle } = await initialized(root);
  const begun = expectStatus(await beginWorkspaceOperation(handle, REQUEST), 'committed').operation;
  const good = readFileSync(headPath(root), 'utf8');
  const parsed = JSON.parse(good) as { content: { pending: null | object }; checksum: string };
  for (const bytes of [good.slice(0, good.length - 7), JSON.stringify({ ...parsed, content: { ...parsed.content, pending: null } }), 'null', JSON.stringify({ ...parsed, extra: 1 })]) {
    writeFileSync(headPath(root), bytes);
    await refusesUnchanged(root, [
      [() => readWorkspaceAuthority(store, BINDING), 'corrupt'],
      [() => freezeWorkspaceAuthority(store, BINDING), 'corrupt'],
      [() => issueWorkspaceSuccessor(store, BINDING, successorRequest(1)), 'corrupt'],
      [() => beginWorkspaceOperation(handle, REQUEST), 'corrupt'],
      [() => endWorkspaceOperation(begun, TERMINAL), 'corrupt'],
    ]);
  }
  writeFileSync(headPath(root), good);
  const origin = readFileSync(originPath(root));
  rmSync(originPath(root));
  await refusesUnchanged(root, [[() => readWorkspaceAuthority(store, BINDING), 'absent']]);
  writeFileSync(originPath(root), origin.toString('utf8').replace('"digest":"sha256:', '"digest":"sha256:0'));
  await refusesUnchanged(root, [[() => endWorkspaceOperation(begun, TERMINAL), 'corrupt']]);
  writeFileSync(originPath(root), origin);
  // A malformed record where the next transition belongs is a torn tail that fails closed, not an idle head.
  writeFileSync(workspaceRecordPath(root, 'workspace-transition-2.json'), '{}');
  await refusesUnchanged(root, [
    [() => readWorkspaceAuthority(store, BINDING), 'corrupt'],
    [() => freezeWorkspaceAuthority(store, BINDING), 'corrupt'],
    [() => endWorkspaceOperation(begun, TERMINAL), 'corrupt'],
  ]);
  rmSync(workspaceRecordPath(root, 'workspace-transition-2.json'));
  expectStatus(await endWorkspaceOperation(begun, TERMINAL), 'committed');
});

fixtureTest('workspace-freeze-successor: simultaneous begin and freeze linearize; begun work stays pending until exact resolution', async root => {
  const { handle } = await initialized(root);
  const [begin, freeze] = await Promise.all([beginWorkspaceOperation(handle, REQUEST), freezeWorkspaceAuthority(openStore(root), BINDING)]);
  expectStatus(freeze, 'committed');
  const store = openStore(root);
  if (begin.status === 'refused') {
    assert.equal(begin.reason, 'frozen', 'begin after freeze is closed');
    assert.equal((await view(store)).pending, null);
    return;
  }
  const operation = expectStatus(begin, 'committed').operation;
  const held = await view(store);
  assert.equal(held.mode, 'freezing');
  assert.equal(held.pending?.operationId, operation.operationId, 'freeze kept the already-begun operation pending');
  await refusesUnchanged(root, [
    [() => issueWorkspaceSuccessor(store, BINDING, successorRequest(1)), 'pending'],
    [() => beginWorkspaceOperation(handle, REQUEST), 'pending'],
  ]);
  expectStatus(await endWorkspaceOperation(operation, TERMINAL), 'committed');
  const frozen = await view(store);
  assert.deepEqual([frozen.mode, frozen.pending], ['freezing', null]);
  await refusesUnchanged(root, [[() => beginWorkspaceOperation(handle, REQUEST), 'frozen']]);
  expectStatus(await issueWorkspaceSuccessor(store, BINDING, successorRequest(1)), 'committed');
});

fixtureTest('workspace-freeze-successor: monotonic CAS successor, exact replay without a second advance, and old callbacks cannot clear successor work', async root => {
  const { store, handle } = await initialized(root);
  const old = expectStatus(await beginWorkspaceOperation(handle, REQUEST), 'committed').operation;
  expectStatus(await endWorkspaceOperation(old, TERMINAL), 'committed');
  const stray = expectStatus(await beginWorkspaceOperation(handle, { ...REQUEST, kind: 'lease-release' }), 'committed').operation;
  expectStatus(await endWorkspaceOperation(stray, { ...TERMINAL, status: 'aborted' }), 'committed');
  const frozen = expectStatus(await freezeWorkspaceAuthority(store, BINDING), 'committed').view;
  expectStatus(await freezeWorkspaceAuthority(store, BINDING), 'replayed');
  const request = successorRequest(1, computeCanonicalSha256('reconciled predecessor'));
  await refusesUnchanged(root, [[() => issueWorkspaceSuccessor(store, BINDING, { ...request, expected: 2 }), 'stale']]);
  const successor = expectStatus(await issueWorkspaceSuccessor(store, BINDING, request), 'committed');
  assert.deepEqual([successor.view.generation, successor.view.mode, successor.view.lastTransition?.generation, successor.handle.generation], [2, 'attached-held', 2, 2]);
  assert.notEqual(successor.view.recipient, frozen.recipient, 'the successor names a new recipient');
  const afterCommit = durableHashes(root);
  const replay = expectStatus(await issueWorkspaceSuccessor(store, BINDING, request), 'replayed');
  assert.equal('handle' in replay, false, 'a replayed transition never re-issues the recipient');
  assert.equal(replay.view.generation, 2);
  assert.deepEqual(durableHashes(root), afterCommit);
  await refusesUnchanged(root, [
    [() => beginWorkspaceOperation(successor.handle, REQUEST), 'not-active'],
    [() => issueWorkspaceSuccessor(store, BINDING, { ...request, evidenceDigest: computeCanonicalSha256('different evidence') }), 'conflict'],
    [() => beginWorkspaceOperation(handle, REQUEST), 'stale'],
    [() => activateWorkspaceRecipient(handle), 'stale'],
  ]);
  expectStatus(await activateWorkspaceRecipient(successor.handle), 'committed');
  const current = expectStatus(await beginWorkspaceOperation(successor.handle, REQUEST), 'committed').operation;
  await refusesUnchanged(root, [
    [() => endWorkspaceOperation(old, { ...TERMINAL, status: 'failed' }), 'stale'],
    [() => endWorkspaceOperation(stray, TERMINAL), 'stale'],
    [() => beginWorkspaceOperation(handle, REQUEST), 'stale'],
  ]);
  const working = durableHashes(root);
  assert.equal(expectStatus(await issueWorkspaceSuccessor(store, BINDING, request), 'replayed').view.pending?.operationId, current.operationId, 'late replay answers without a handle or write');
  assert.deepEqual(durableHashes(root), working);
  await refusesUnchanged(root, [[() => endWorkspaceOperation(old, TERMINAL), 'stale']]);
  assert.equal((await view(store)).pending?.operationId, current.operationId);
  expectStatus(await endWorkspaceOperation(current, TERMINAL), 'committed');
  assert.deepEqual(await facts(store), { generation: 2, revision: frozen.revision + 4, mode: 'active', pending: null, lastTransition: successor.view.lastTransition, tail: 'none' });
});

fixtureTest('workspace-freeze-successor: a lost begin reply stays pending through freeze; no successor while it is unresolved', async root => {
  const { store, handle } = await initialized(root);
  expectStatus(await lostReplyAfter('workspace-authority', () => beginWorkspaceOperation(handle, REQUEST)), 'uncertain');
  const orphan = await view(store);
  assert.equal(orphan.pending?.kind, REQUEST.kind, 'lost begin reply left durable pending work');
  const frozen = expectStatus(await freezeWorkspaceAuthority(store, BINDING), 'committed').view;
  assert.deepEqual([frozen.mode, frozen.pending], ['freezing', orphan.pending], 'freeze never treats pending work as idle');
  await refusesUnchanged(root, [
    [() => issueWorkspaceSuccessor(store, BINDING, successorRequest(1)), 'pending'],
    [() => beginWorkspaceOperation(handle, REQUEST), 'pending'],
  ]);
  expectStatus(await freezeWorkspaceAuthority(store, BINDING), 'replayed');
});

for (const resolver of ['end', 'freeze'] as const) {
  fixtureTest(`workspace-freeze-successor: a torn terminal tail replays its exact facts once through ${resolver}; other facts conflict`, async root => {
    const { store, handle } = await initialized(root);
    const operation = expectStatus(await beginWorkspaceOperation(handle, REQUEST), 'committed').operation;
    expectStatus(await lostReplyAfter('workspace-operation-', () => endWorkspaceOperation(operation, TERMINAL)), 'uncertain');
    const torn = await view(store);
    assert.deepEqual([torn.tail, torn.pending?.operationId], ['operation-terminal', operation.operationId], 'terminal recorded, head not yet cleared: still pending');
    await refusesUnchanged(root, [
      [() => endWorkspaceOperation(operation, { ...TERMINAL, status: 'failed' }), 'conflict'],
      [() => beginWorkspaceOperation(handle, REQUEST), 'tail-unresolved'],
      [() => issueWorkspaceSuccessor(store, BINDING, successorRequest(1)), 'tail-unresolved'],
    ]);
    if (resolver === 'end') expectStatus(await endWorkspaceOperation(operation, TERMINAL), 'replayed');
    else expectStatus(await freezeWorkspaceAuthority(store, BINDING), 'committed');
    const cleared = await view(store);
    assert.deepEqual([cleared.pending, cleared.tail, cleared.mode], [null, 'none', resolver === 'end' ? 'active' : 'freezing']);
    const settled = durableHashes(root);
    expectStatus(await endWorkspaceOperation(operation, TERMINAL), 'replayed');
    assert.deepEqual(durableHashes(root), settled, 'a later exact end replays without writing');
    await refusesUnchanged(root, [[() => endWorkspaceOperation(operation, { ...TERMINAL, status: 'failed' }), 'conflict']]);
  });
}

fixtureTest('workspace-freeze-successor: a torn transition tail is applied once by the restorer; the successor CAS never advances twice', async root => {
  const { store } = await initialized(root);
  expectStatus(await freezeWorkspaceAuthority(store, BINDING), 'committed');
  const request = successorRequest(1);
  expectStatus(await lostReplyAfter('workspace-transition-', () => issueWorkspaceSuccessor(store, BINDING, request)), 'uncertain');
  const transition = await view(store);
  assert.deepEqual([transition.generation, transition.tail], [1, 'transition']);
  await refusesUnchanged(root, [[() => issueWorkspaceSuccessor(store, BINDING, request), 'tail-unresolved']]);
  const resolved = expectStatus(await freezeWorkspaceAuthority(store, BINDING), 'committed').view;
  assert.deepEqual([resolved.generation, resolved.mode, resolved.tail, resolved.revision], [2, 'freezing', 'none', transition.revision + 1]);
  assert.notEqual(resolved.recipient, transition.recipient, 'the committed transition recipient is published');
  const applied = durableHashes(root);
  assert.equal(expectStatus(await issueWorkspaceSuccessor(store, BINDING, request), 'replayed').view.generation, 2, 'the transition advanced exactly once');
  expectStatus(await freezeWorkspaceAuthority(store, BINDING), 'replayed');
  assert.deepEqual(durableHashes(root), applied);
  await refusesUnchanged(root, [[() => issueWorkspaceSuccessor(store, BINDING, successorRequest(1, computeCanonicalSha256('other'))), 'conflict']]);
  const third = expectStatus(await issueWorkspaceSuccessor(store, BINDING, successorRequest(2)), 'committed');
  assert.deepEqual([third.view.generation, third.handle.generation], [3, 3]);
});
