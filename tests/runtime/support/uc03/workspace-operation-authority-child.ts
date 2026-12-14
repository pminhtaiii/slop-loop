/**
 * Selected-workspace supplement fixtures and fresh-process child. Cut children perform real writes
 * through the public supplement and block at a barrier (inside the held task lock, or after a committed
 * reply) until the parent's external kill. Restore children start a distinct process and obtain
 * authority only from validated restoration; forged handles are rebuilt from the cut child's strings.
 */
import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeCanonicalSha256 } from '../../../../src/contracts/foundation/uc03.ts';
import { computeWorkspaceVolumeIds } from '../../../../src/foundation/docker-workspace-policy.ts';
import { StatePortStore } from '../../../../src/persistence/adapters/state-port-test-support.ts';
import {
  activateWorkspaceRecipient,
  beginWorkspaceOperation,
  beginWorkspaceRecoveryObservation,
  endWorkspaceRecoveryObservation,
  replayWorkspaceOperationTerminal,
  endWorkspaceOperation,
  freezeWorkspaceAuthority,
  initializeWorkspaceAuthority,
  issueWorkspaceSuccessor,
  readWorkspaceAuthority,
  type WorkspaceAuthorityBinding,
  type WorkspaceOperationHandle,
  type WorkspaceRecipientHandle,
} from '../../../../src/persistence/adapters/workspace-operation-authority.ts';
import { DurableStore } from '../../../../src/persistence/store.ts';

const PREFIX = 'uc03-ws-authority-';
const digest = (label: string): string => computeCanonicalSha256(`workspace-authority-fixture:${label}`);
const TASK = { taskId: 'task-ws-authority', runId: 'run-ws-authority', workspaceId: 'ws-authority' } as const;
const VOLUMES = computeWorkspaceVolumeIds(TASK.taskId, TASK.workspaceId);
/** The owner's full five-field `RealTierImage`; a binding names its canonical digest and platform. */
export const FIXTURE_IMAGE = { label: 'fixture-image:real-tier', imageId: digest('image'), base: `python:3.12-alpine@${digest('base')}`, platform: 'linux/amd64', user: '1000:1000' } as const;

export const BINDING: WorkspaceAuthorityBinding = {
  ...TASK,
  repositoryId: 'repo-ws-authority',
  workingRoot: 'fixture-working-copy-root',
  w1: digest('w1-preparation'),
  criteria: digest('criteria'),
  check: digest('check'),
  config: digest('config'),
  limits: digest('limits'),
  profile: digest('profile'),
  image: computeCanonicalSha256(FIXTURE_IMAGE),
  platform: FIXTURE_IMAGE.platform,
  daemon: { endpoint: 'fixture-endpoint', identity: 'fixture-daemon' },
  resources: { ...VOLUMES },
};
export const REQUEST = { kind: 'command', payloadDigest: digest('payload'), resources: [VOLUMES.repoVolumeId] } as const;
export const TERMINAL = { status: 'succeeded', evidenceDigest: digest('terminal-evidence') } as const;

export function openStore(root: string): DurableStore {
  return new DurableStore(root);
}

export function originPath(root: string): string {
  return join(root, 'workspace-owners', computeCanonicalSha256(TASK.taskId).slice(7) + '.json');
}

export function workspaceRecordPath(root: string, name: string): string {
  return new StatePortStore(openStore(root), TASK.taskId).statePath(TASK.taskId, name);
}

export function headPath(root: string): string {
  return workspaceRecordPath(root, 'workspace-authority.json');
}

/** A fresh store holding a real-shaped immutable initial owner record in its published `{ content, digest }` form. */
export async function seedFixture(into?: string): Promise<string> {
  const root = into ?? mkdtempSync(join(tmpdir(), PREFIX));
  await openStore(root).init();
  const content = {
    schemaVersion: 1,
    store: { path: root, device: 0, inode: 0, birth: 0 },
    ids: { ...TASK },
    repositoryId: BINDING.repositoryId,
    preparation: BINDING.w1,
    profile: BINDING.profile,
    hostRevision: 'fixture-host-revision',
    image: { ...FIXTURE_IMAGE },
    volumes: { ...VOLUMES },
    executor: { adapter: 'fixture-adapter', incarnation: 'fixture-incarnation', generation: 1, pid: 1 },
  };
  mkdirSync(dirname(originPath(root)), { recursive: true });
  writeFileSync(originPath(root), JSON.stringify({ content, digest: computeCanonicalSha256(content) }));
  mkdirSync(dirname(headPath(root)), { recursive: true });
  return root;
}

export function removeFixture(root: string): void {
  const target = realpathSync(root);
  const within = relative(realpathSync(tmpdir()), target);
  assert.ok(within && !within.startsWith('..') && !within.includes(':') && basename(target).startsWith(PREFIX));
  rmSync(target, { recursive: true, force: true });
}

/** Full durable path set and content hashes, excluding only the transient lock directory. */
export function durableHashes(root: string): Readonly<Record<string, string>> {
  const result: Record<string, string> = {};
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === 'locks') continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else result[relative(root, path).replaceAll('\\', '/')] = createHash('sha256').update(readFileSync(path)).digest('hex');
    }
  };
  visit(root);
  return result;
}

export type Cut = 'begin' | 'freeze' | 'transition' | 'commit' | 'terminal-active' | 'terminal-held';
/** The predecessor generation a successor CAS expects. */
export type Expected = number;
export interface BarrierMessage {
  readonly type: 'barrier';
  readonly pid: number;
  readonly cut: Cut;
  readonly operationId: string | null;
  readonly expected: Expected | null;
}
export interface Step {
  readonly label: string;
  readonly status: string;
  readonly reason: string | null;
  readonly generation: number | null;
  readonly mode: string | null;
  readonly pending: string | null;
  readonly tail: string | null;
  readonly unchanged: boolean;
}
export interface RestoredMessage {
  readonly type: 'restored';
  readonly pid: number;
  readonly steps: readonly Step[];
}
export type ChildMessage = BarrierMessage | RestoredMessage;

export interface OwnedChild {
  readonly child: ChildProcess;
  readonly closed: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  readonly message: Promise<ChildMessage>;
  readonly output: () => string;
}

/** Source and emitted children resolve beside this module. The IPC watchdog is infrastructure failure, never crash proof. */
export function launchChild(args: readonly string[]): OwnedChild {
  const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
  const entry = fileURLToPath(new URL(`./workspace-operation-authority-child.${extension}`, import.meta.url));
  const child = fork(entry, [...args], { execArgv: [], stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
  let output = '';
  const capture = (chunk: Buffer): void => {
    output = `${output}${chunk.toString('utf8')}`.slice(-16384);
  };
  child.stdout?.on('data', capture);
  child.stderr?.on('data', capture);
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once('close', (code, signal) => resolve({ code, signal }));
    child.once('error', reject);
  });
  const message = new Promise<ChildMessage>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`INFRASTRUCTURE: child IPC watchdog expired (${args.join(' ')}): ${output}`)), 20000);
    child.once('message', value => {
      clearTimeout(timer);
      resolve(value as ChildMessage);
    });
    void closed.then(result => {
      clearTimeout(timer);
      reject(new Error(`child closed before message ${JSON.stringify(result)}: ${output}`));
    });
  });
  void closed.catch(() => undefined);
  void message.catch(() => undefined);
  return { child, closed, message, output: () => output };
}

/** Requires a live, signal-probe-visible process before the external kill, then observes its death. */
export async function killLiveChild(owned: OwnedChild, pid: number): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  assert.equal(owned.child.pid, pid, 'barrier names the launched process');
  assert.deepEqual([owned.child.exitCode, owned.child.signalCode], [null, null], 'child is still live at the barrier');
  assert.equal(process.kill(pid, 0), true);
  assert.equal(owned.child.kill('SIGKILL'), true);
  const death = await owned.closed;
  assert.ok(death.signal === 'SIGKILL' || (process.platform === 'win32' && death.code !== 0), JSON.stringify(death));
  return death;
}

export async function stopChild(owned: OwnedChild): Promise<void> {
  if (owned.child.pid !== undefined && owned.child.exitCode === null && owned.child.signalCode === null) owned.child.kill('SIGKILL');
  await owned.closed.catch(() => undefined);
}

function send(message: ChildMessage): Promise<void> {
  return new Promise((resolve, reject) => process.send?.(message, (error: Error | null) => (error ? reject(error) : resolve())));
}

async function barrier(cut: Cut, operationId: string | null, expected: Expected | null): Promise<never> {
  await send({ type: 'barrier', pid: process.pid, cut, operationId, expected });
  return new Promise<never>(() => undefined);
}

function ok<T extends { status: string }>(result: T): Extract<T, { status: 'committed' }> {
  assert.equal(result.status, 'committed', JSON.stringify(result));
  return result as Extract<T, { status: 'committed' }>;
}

/** Blocks inside the held task lock immediately after the first real write matching `predicate` commits. */
function blockAfterWrite(predicate: (name: string, value: unknown) => boolean, onHit: () => Promise<never>): void {
  const write = StatePortStore.prototype.writeJson;
  StatePortStore.prototype.writeJson = async function (path, value) {
    await write.call(this, path, value);
    if (predicate(basename(path), value)) {
      StatePortStore.prototype.writeJson = write;
      await onHit();
    }
  };
}

function headField(value: unknown, field: string): unknown {
  return (value as { content: Record<string, unknown> }).content[field];
}

async function cutChild(root: string, cut: Cut): Promise<void> {
  const store = openStore(root);
  const handle = ok(await initializeWorkspaceAuthority(store, BINDING)).handle;
  const current = async (): Promise<Expected> => {
    const read = await readWorkspaceAuthority(store, BINDING);
    assert.equal(read.status, 'observed');
    return read.view.generation;
  };
  if (cut === 'terminal-active' || cut === 'terminal-held') {
    let operation: { operationId: string };
    let end: () => ReturnType<typeof endWorkspaceOperation>;
    if (cut === 'terminal-held') {
      ok(await freezeWorkspaceAuthority(store, BINDING));
      const successor = ok(await issueWorkspaceSuccessor(store, BINDING, { expected: 1, evidenceDigest: TERMINAL.evidenceDigest }));
      const observation = ok(await beginWorkspaceRecoveryObservation(successor.handle)).observation;
      operation = observation;
      end = () => endWorkspaceRecoveryObservation(observation, TERMINAL);
    } else {
      const begun = ok(await beginWorkspaceOperation(handle, REQUEST)).operation;
      operation = begun;
      end = () => endWorkspaceOperation(begun, TERMINAL);
    }
    blockAfterWrite(
      name => name === `workspace-operation-${operation.operationId}.json`,
      () => barrier(cut, operation.operationId, null),
    );
    await end();
  } else if (cut === 'begin') {
    blockAfterWrite(
      (name, value) => name === 'workspace-authority.json' && headField(value, 'pending') !== null,
      () => barrier(cut, null, null),
    );
    await beginWorkspaceOperation(handle, REQUEST);
  } else if (cut === 'freeze') {
    const operation = ok(await beginWorkspaceOperation(handle, REQUEST)).operation;
    ok(await endWorkspaceOperation(operation, TERMINAL));
    blockAfterWrite(
      (name, value) => name === 'workspace-authority.json' && headField(value, 'mode') === 'freezing',
      () => barrier(cut, operation.operationId, null),
    );
    await freezeWorkspaceAuthority(store, BINDING);
  } else {
    ok(await freezeWorkspaceAuthority(store, BINDING));
    const expected = await current();
    const request = { expected, evidenceDigest: TERMINAL.evidenceDigest };
    if (cut === 'transition') {
      blockAfterWrite(
        name => name === 'workspace-transition-2.json',
        () => barrier(cut, null, expected),
      );
      await issueWorkspaceSuccessor(store, BINDING, request);
    } else {
      ok(await issueWorkspaceSuccessor(store, BINDING, request));
      // Committed and lock released; the reply is lost when the parent kills here.
      await barrier(cut, null, expected);
    }
  }
  throw new Error(`cut ${cut} was not reached`);
}

async function restoreChild(root: string, cut: Cut, barrierFacts: BarrierMessage): Promise<RestoredMessage> {
  const store = openStore(root);
  const steps: Step[] = [];
  const step = async <T extends { status: string; reason?: string; view?: { generation: number; mode: string; pending: { operationId: string } | null; tail: string } }>(
    label: string,
    call: () => Promise<T>,
  ): Promise<T> => {
    const before = durableHashes(root);
    const result = await call();
    const view = result.view;
    steps.push({
      label,
      status: result.status,
      reason: result.reason ?? null,
      generation: view?.generation ?? null,
      mode: view?.mode ?? null,
      pending: view?.pending?.operationId ?? null,
      tail: view?.tail ?? null,
      unchanged: JSON.stringify(durableHashes(root)) === JSON.stringify(before),
    });
    return result;
  };
  const read = (): Promise<Awaited<ReturnType<typeof readWorkspaceAuthority>>> => step('read', () => readWorkspaceAuthority(store, BINDING));
  const forged = (generation: number): WorkspaceRecipientHandle => JSON.parse(JSON.stringify({ kind: 'workspace-recipient', taskId: TASK.taskId, generation })) as WorkspaceRecipientHandle;
  const successor = (label: string, expected: Expected): ReturnType<typeof issueWorkspaceSuccessor> =>
    step(label, () => issueWorkspaceSuccessor(store, BINDING, { expected, evidenceDigest: TERMINAL.evidenceDigest }));
  const fresh = async (): Promise<Expected> => {
    const observed = await read();
    assert.equal(observed.status, 'observed');
    return observed.view.generation;
  };
  const operate = async (handle: WorkspaceRecipientHandle): Promise<void> => {
    await step('forged-begin', () => beginWorkspaceOperation(forged(handle.generation), REQUEST));
    await step('activate', () => activateWorkspaceRecipient(handle));
    const begun = await step('begin', () => beginWorkspaceOperation(handle, REQUEST));
    if (begun.status === 'committed') await step('end', () => endWorkspaceOperation(begun.operation, TERMINAL));
  };
  const pending = await fresh();
  if (cut === 'terminal-active' || cut === 'terminal-held') {
    const operationId = barrierFacts.operationId ?? 'missing';
    const replay = await step('terminal-replay', () => replayWorkspaceOperationTerminal(store, BINDING, operationId));
    assert.equal(replay.status, 'replayed');
    if (replay.status !== 'replayed') throw new Error('fixture-replay');
    assert.equal(replay.operation.operationId, operationId);
    assert.equal(replay.operation.generation, pending);
    assert.deepEqual(replay.operation.resources, cut === 'terminal-held' ? Object.values(BINDING.resources) : REQUEST.resources);
    assert.deepEqual(replay.terminal, TERMINAL);
    assert.deepEqual(Object.keys(replay).sort(), ['operation', 'status', 'terminal', 'view']);
    const after = durableHashes(root);
    assert.equal((await step('terminal-replay-idle', () => replayWorkspaceOperationTerminal(store, BINDING, operationId))).status, 'replayed');
    assert.deepEqual(durableHashes(root), after);
  } else if (cut === 'begin') {
    const operationId = steps[0]?.pending ?? 'missing';
    const forgedOperation = JSON.parse(JSON.stringify({ kind: 'workspace-operation', taskId: TASK.taskId, operationId, generation: 1 })) as WorkspaceOperationHandle;
    await step('forged-begin', () => beginWorkspaceOperation(forged(1), REQUEST));
    await step('forged-end', () => endWorkspaceOperation(forgedOperation, TERMINAL));
    await step('freeze', () => freezeWorkspaceAuthority(store, BINDING));
    await successor('successor', await fresh());
    await read();
  } else if (cut === 'freeze') {
    const issued = await successor('successor', pending);
    if (issued.status === 'committed') await operate(issued.handle);
    await read();
  } else {
    const expected = barrierFacts.expected ?? pending;
    if (cut === 'transition') {
      await successor('successor-before-tail', expected);
      // The restorer entry replays the committed transition exactly once, then closes begin.
      await step('freeze', () => freezeWorkspaceAuthority(store, BINDING));
      await successor('successor-replay', expected);
      await step('freeze-again', () => freezeWorkspaceAuthority(store, BINDING));
    } else {
      await successor('successor-replay', expected);
      await step('freeze', () => freezeWorkspaceAuthority(store, BINDING));
    }
    const issued = await successor('successor-next', await fresh());
    if (issued.status === 'committed') await operate(issued.handle);
    await read();
  }
  return { type: 'restored', pid: process.pid, steps };
}

async function main(): Promise<void> {
  const [role, root, cut, facts] = process.argv.slice(2) as [string, string, Cut, string | undefined];
  if (role === 'cut') await cutChild(root, cut);
  else await send(await restoreChild(root, cut, JSON.parse(facts ?? 'null') as BarrierMessage));
  process.disconnect();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.on('message', () => {
    /* Keep IPC alive at the parent-owned barrier. */
  });
  main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
    process.disconnect();
  });
}
import * as authority from '../../../../src/persistence/adapters/workspace-operation-authority.ts';

/** Round2 pure A boundary check; no assembly, lifecycle, provider or child process. */
export async function verifyRound2Observation(): Promise<void> {
  assert.equal(typeof authority.withWorkspaceOperationObservation, 'function', 'genuine operation metadata requires the synchronous A guard');
  assert.equal(typeof authority.inspectWorkspaceEffectRecipient, 'function', 'B needs private recipient provenance');
  const root = await seedFixture();
  try {
    const store = openStore(root);
    const initial = await initializeWorkspaceAuthority(store, BINDING);
    assert.equal(initial.status, 'committed');
    if (initial.status !== 'committed') throw new Error('fixture-initialize');
    const observed = await authority.inspectWorkspaceEffectRecipient(initial.handle, store, BINDING);
    assert.equal(observed.status, 'observed');
    if (observed.status !== 'observed') throw new Error('fixture-attestation');
    assert.deepEqual(observed.identity, { image: FIXTURE_IMAGE, profileDigest: BINDING.profile, origin: 'initial', mode: 'active' });
    assert.equal((await authority.inspectWorkspaceEffectRecipient({ ...initial.handle }, store, BINDING)).status, 'refused');
    assert.equal((await authority.inspectWorkspaceEffectRecipient(initial.handle, openStore(root), BINDING)).status, 'refused');
    assert.equal((await authority.inspectWorkspaceEffectRecipient(initial.handle, store, { ...BINDING, profile: TERMINAL.evidenceDigest })).status, 'refused');
    const begun = await beginWorkspaceOperation(initial.handle, REQUEST);
    assert.equal(begun.status, 'committed');
    if (begun.status !== 'committed') throw new Error('fixture-begin');
    let calls = 0;
    const use = () => ++calls;
    const before = durableHashes(root);
    assert.deepEqual(authority.withWorkspaceOperationObservation(begun.operation, use), { status: 'observed', value: 1 });
    assert.deepEqual(durableHashes(root), before);
    assert.deepEqual(authority.withWorkspaceOperationObservation({ ...begun.operation }, use), { status: 'unavailable' });
    const lock = join(store.lockDir, `uc03v02-${BINDING.taskId}.lock`);
    writeFileSync(lock, JSON.stringify({ pid: process.pid, token: 'occupied', createdAt: Date.now() }));
    const locked = durableHashes(root);
    assert.deepEqual(authority.withWorkspaceOperationObservation(begun.operation, use), { status: 'unavailable' });
    assert.deepEqual(durableHashes(root), locked);
    const { unlinkSync } = await import('node:fs');
    unlinkSync(lock);
    const callbackError = new Error('consumer-failed');
    assert.throws(
      () =>
        authority.withWorkspaceOperationObservation(begun.operation, () => {
          calls++;
          throw callbackError;
        }),
      error => error === callbackError,
    );
    assert.equal(calls, 2, 'callback failures are neither translated nor retried');
    assert.deepEqual(
      authority.withWorkspaceOperationObservation(begun.operation, async () => {
        calls++;
      }),
      { status: 'unavailable' },
    );
    assert.equal(calls, 2, 'native async callbacks never start');
    assert.deepEqual(
      authority.withWorkspaceOperationObservation(begun.operation, () => ({
        then() {
          return undefined;
        },
      })),
      { status: 'unavailable' },
    );
    const canonical = workspaceRecordPath(root, 'control.json');
    for (const mode of ['paused', 'ended']) {
      writeFileSync(canonical, JSON.stringify({ mode }));
      const paused = durableHashes(root);
      const next: number = calls + 1;
      assert.deepEqual(authority.withWorkspaceOperationObservation(begun.operation, use), { status: 'observed', value: next });
      assert.deepEqual(durableHashes(root), paused, 'UC05 stop is metadata/cancellation compatible');
    }
    const head = JSON.parse(readFileSync(headPath(root), 'utf8'));
    for (const name of [`workspace-operation-${begun.operation.operationId}.json`, 'workspace-transition-2.json']) {
      writeFileSync(workspaceRecordPath(root, name), '{}');
      const corrupt = durableHashes(root);
      assert.deepEqual(authority.withWorkspaceOperationObservation(begun.operation, use), { status: 'unavailable' });
      assert.deepEqual(durableHashes(root), corrupt);
      unlinkSync(workspaceRecordPath(root, name));
    }
    const origin = readFileSync(originPath(root), 'utf8');
    const changed = JSON.parse(origin);
    changed.content.hostRevision = 'rehashed-origin';
    changed.digest = computeCanonicalSha256(changed.content);
    writeFileSync(originPath(root), JSON.stringify(changed));
    assert.deepEqual(authority.withWorkspaceOperationObservation(begun.operation, use), { status: 'unavailable' });
    assert.equal((await authority.inspectWorkspaceEffectRecipient(initial.handle, store, BINDING)).status, 'refused');
    writeFileSync(originPath(root), origin);
    assert.deepEqual(JSON.parse(readFileSync(headPath(root), 'utf8')), head);
    await freezeWorkspaceAuthority(store, BINDING);
    const frozen = durableHashes(root);
    assert.deepEqual(authority.withWorkspaceOperationObservation(begun.operation, use), { status: 'unavailable' });
    assert.deepEqual(durableHashes(root), frozen);
    await endWorkspaceOperation(begun.operation, TERMINAL);
    const successor = await issueWorkspaceSuccessor(store, BINDING, { expected: 1, evidenceDigest: TERMINAL.evidenceDigest });
    assert.equal(successor.status, 'committed');
    if (successor.status !== 'committed') throw new Error('fixture-successor');
    assert.equal((await authority.inspectWorkspaceEffectRecipient(initial.handle, store, BINDING)).status, 'refused');
    for (const mode of ['attached-held', 'active']) {
      if (mode === 'active') await activateWorkspaceRecipient(successor.handle);
      const attestation = await authority.inspectWorkspaceEffectRecipient(successor.handle, store, BINDING);
      assert.equal(attestation.status, 'observed');
      if (attestation.status === 'observed') assert.deepEqual([attestation.identity.origin, attestation.identity.mode], ['state-only-successor', mode]);
    }
    assert.deepEqual(authority.withWorkspaceOperationObservation(begun.operation, use), { status: 'unavailable' });
    console.log('round2 pure A provenance/observation checks passed');
  } finally {
    removeFixture(root);
  }
}

/** New public replay boundary: no pending handle is recovered or accepted. */
export async function verifyTerminalReplay(): Promise<void> {
  assert.equal(typeof authority.replayWorkspaceOperationTerminal, 'function', 'canonical terminal replay must be available');
  const root = await seedFixture();
  try {
    const store = openStore(root);
    const initial = ok(await initializeWorkspaceAuthority(store, BINDING));
    const operation = ok(await beginWorkspaceOperation(initial.handle, REQUEST)).operation;
    const replay = () => authority.replayWorkspaceOperationTerminal(store, BINDING, operation.operationId);
    const unchanged = async (call: () => Promise<{ status: string }>): Promise<void> => {
      const before = durableHashes(root);
      assert.equal((await call()).status, 'refused');
      assert.deepEqual(durableHashes(root), before);
    };
    await unchanged(replay); // Even fully resolved-looking foreign/B inventory cannot invent A's terminal.
    await unchanged(() => authority.replayWorkspaceOperationTerminal(store, BINDING, '../escape'));
    const path = workspaceRecordPath(root, `workspace-operation-${operation.operationId}.json`);
    const write = StatePortStore.prototype.writeJson;
    StatePortStore.prototype.writeJson = async function (path, value) {
      await write.call(this, path, value);
      if (basename(path).startsWith('workspace-operation-')) throw new Error('terminal committed; head not cleared');
    };
    try {
      assert.equal((await endWorkspaceOperation(operation, TERMINAL)).status, 'uncertain');
    } finally {
      StatePortStore.prototype.writeJson = write;
    }
    const canonical = readFileSync(path, 'utf8');
    const terminal = JSON.parse(canonical);
    for (const change of [
      () => writeFileSync(path, '{'),
      () => writeFileSync(path, JSON.stringify({ ...terminal, binding: digest('foreign') })),
      () => {
        const content = { ...terminal.content, operation: { ...terminal.content.operation, generation: 2 } };
        writeFileSync(path, JSON.stringify({ ...terminal, content, checksum: computeCanonicalSha256({ protocol: terminal.protocol, binding: terminal.binding, content }) }));
      },
      () => {
        const content = { ...terminal.content, operation: { ...terminal.content.operation, resources: ['foreign-volume'] } };
        writeFileSync(path, JSON.stringify({ ...terminal, content, checksum: computeCanonicalSha256({ protocol: terminal.protocol, binding: terminal.binding, content }) }));
      },
    ]) {
      change();
      await unchanged(replay);
      writeFileSync(path, canonical);
    }
    const pending = await readWorkspaceAuthority(store, BINDING);
    assert.equal(pending.status, 'observed');
    if (pending.status !== 'observed') throw new Error('fixture-pending');
    const result = await replay();
    assert.equal(result.status, 'replayed');
    if (result.status !== 'replayed') throw new Error('fixture-replay');
    assert.deepEqual(result.operation, pending.view.pending);
    assert.deepEqual(result.terminal, TERMINAL);
    assert.deepEqual([result.view.mode, result.view.generation, result.view.recipient, result.view.pending], ['active', 1, initial.view.recipient, null]);
    assert.deepEqual(Object.keys(result).sort(), ['operation', 'status', 'terminal', 'view']);
    const idle = durableHashes(root);
    assert.equal((await replay()).status, 'replayed');
    assert.deepEqual(durableHashes(root), idle);
    const newer = ok(await beginWorkspaceOperation(initial.handle, REQUEST)).operation;
    await unchanged(replay);
    const current = await readWorkspaceAuthority(store, BINDING);
    assert.equal(current.status, 'observed');
    if (current.status === 'observed') assert.equal(current.view.pending?.operationId, newer.operationId);
    ok(await endWorkspaceOperation(newer, TERMINAL));
    ok(await freezeWorkspaceAuthority(store, BINDING));
    ok(await issueWorkspaceSuccessor(store, BINDING, { expected: 1, evidenceDigest: TERMINAL.evidenceDigest }));
    await unchanged(replay);
  } finally {
    removeFixture(root);
  }
}
