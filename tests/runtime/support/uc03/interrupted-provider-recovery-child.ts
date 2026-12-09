/**
 * Recovery-only child: owner writes are real. Write cuts barrier inside StatePortStore.writeJson while
 * the actual task lock is still held; only the parent's external kill ends the process there.
 */
import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { recoverDurableInterruptedProviderAttempt } from '../../../../src/foundation/durable-recovery-handoffs.ts';
import { StatePortStore } from '../../../../src/persistence/adapters/state-port-v02-storage.ts';
import { createDeepSeekTransport } from '../../../../src/foundation/deepseek-transport.ts';
import { HostModelPortV02 } from '../../../../src/foundation/model-v02.ts';
import { createRuntimeReviewer } from '../../../../src/foundation/reviewer.ts';
import type { InterruptedProviderRecoveryResultV02 } from '../../../../src/foundation/durable-interrupted-provider-recovery.ts';
import type { InterruptedAttemptObservationV02 } from '../../../../src/persistence/adapters/state-port-v02-interrupted-attempt.ts';
import type { BudgetLedger } from '../../../../src/contracts/foundation/uc03.ts';
import { fixture, openOwner, queryFor, type Fixture, type Role } from './provider-reservation-restart-child.ts';

export type RecoveryCut = 'receipt' | 'attempt' | 'claim' | 'commit' | 'link' | 'complete';
/** Cuts whose barrier runs inside the owner's task lock, immediately after the named real write. */
export const IN_LOCK_CUTS = ['receipt', 'attempt', 'claim', 'link'] as const;

export type DurableHashes = Readonly<Record<string, string>>;

export interface IngressHashes {
  readonly before: DurableHashes;
  readonly after: DurableHashes;
}

export interface BarrierMessage {
  readonly type: 'barrier';
  readonly pid: number;
  readonly phase: string;
  readonly written?: string;
  readonly fetches?: number;
  readonly begins?: number;
  readonly confirmations?: number;
  readonly outcomes?: number;
  readonly usage?: unknown;
}

export interface RecoveredMessage {
  readonly type: 'recovered';
  readonly pid: number;
  readonly result: InterruptedProviderRecoveryResultV02;
  readonly records: number;
  readonly ingress: readonly IngressHashes[];
}

export interface SettledMessage {
  readonly type: 'settled';
  readonly pid: number;
  readonly fetches: number;
  readonly outcomes: number;
}

export type ProviderMessage = BarrierMessage | RecoveredMessage | SettledMessage;

const MAX_IPC_BYTES = 192 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function optionalCount(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (!isCount(value)) throw new Error(`invalid IPC ${key}`);
  return value;
}

function isHashes(value: unknown): value is DurableHashes {
  return isRecord(value) && Object.values(value).every(digest => typeof digest === 'string' && /^[0-9a-f]{64}$/u.test(digest));
}

function isRecoveryResult(value: unknown): value is InterruptedProviderRecoveryResultV02 {
  if (!isRecord(value) || (value['status'] !== 'uncertain-held' && value['status'] !== 'reconciliation-required')) return false;
  if (value['limitation'] !== undefined && value['limitation'] !== 'launch-history-not-observable') return false;
  const observation = value['observation'];
  if (!isRecord(observation) || typeof observation['claimStatus'] !== 'string' || typeof observation['attemptStatus'] !== 'string') return false;
  for (const key of ['task', 'control', 'admission', 'trustedAdmission', 'originalTask', 'claim', 'attempt', 'outcome'] as const) if (!isRecord(observation[key])) return false;
  const outcome = observation['outcome'] as Record<string, unknown>;
  return outcome['status'] === 'no-outcome' || (outcome['status'] === 'recorded-outcome' && isRecord(outcome['receipt']));
}

/** Narrows one bounded, untrusted IPC value to a known variant before any typed use. */
export function parseProviderMessage(value: unknown): ProviderMessage {
  if (!isRecord(value)) throw new Error('invalid IPC message: expected an object');
  if (Buffer.byteLength(JSON.stringify(value)) > MAX_IPC_BYTES) throw new Error('invalid IPC message: unbounded');
  const pid = value['pid'];
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) throw new Error('invalid IPC message: pid');
  switch (value['type']) {
    case 'barrier': {
      const phase = value['phase'];
      const written = value['written'];
      if (typeof phase !== 'string' || (written !== undefined && typeof written !== 'string')) throw new Error('invalid IPC barrier');
      const fetches = optionalCount(value, 'fetches');
      const begins = optionalCount(value, 'begins');
      const confirmations = optionalCount(value, 'confirmations');
      const outcomes = optionalCount(value, 'outcomes');
      const usage = value['usage'];
      return {
        type: 'barrier',
        pid,
        phase,
        ...(written === undefined ? {} : { written }),
        ...(fetches === undefined ? {} : { fetches }),
        ...(begins === undefined ? {} : { begins }),
        ...(confirmations === undefined ? {} : { confirmations }),
        ...(outcomes === undefined ? {} : { outcomes }),
        ...(usage === undefined ? {} : { usage }),
      };
    }
    case 'recovered': {
      const { result, records, ingress } = value;
      if (!isRecoveryResult(result) || !isCount(records)) throw new Error('invalid IPC recovered result');
      if (!Array.isArray(ingress) || !ingress.every(pair => isRecord(pair) && isHashes(pair['before']) && isHashes(pair['after']))) throw new Error('invalid IPC ingress hashes');
      return { type: 'recovered', pid, result, records, ingress: ingress as IngressHashes[] };
    }
    case 'settled': {
      const { fetches, outcomes } = value;
      if (!isCount(fetches) || !isCount(outcomes)) throw new Error('invalid IPC settled counts');
      return { type: 'settled', pid, fetches, outcomes };
    }
    default:
      throw new Error('invalid IPC message: unknown variant');
  }
}

export interface ProviderChild {
  readonly child: ChildProcess;
  /** Resolves on close of a started process; rejects only when the process never started. */
  readonly closed: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  readonly message: Promise<ProviderMessage>;
  readonly output: () => string;
}

/** Wraps a spawned child with bounded output, one validated IPC message and a spawn-safe close. */
export function superviseProviderChild(child: ChildProcess, label: string): ProviderChild {
  let output = '';
  for (const stream of [child.stdout, child.stderr])
    stream?.on('data', (chunk: Buffer) => {
      output = (output + chunk.toString('utf8')).slice(-16384);
    });
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once('close', (code, signal) => resolve({ code, signal }));
    // A started process always closes; only a spawn failure (no PID) ends supervision with an error.
    child.on('error', error => {
      if (child.pid === undefined) reject(error);
      else output = `${output}\n[child error] ${error.message}`.slice(-16384);
    });
  });
  const message = new Promise<ProviderMessage>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`child IPC timeout ${label}: ${output}`)), 10000);
    child.once('message', (value: unknown) => {
      clearTimeout(timer);
      try {
        resolve(parseProviderMessage(value));
      } catch (error: unknown) {
        reject(error);
      }
    });
    closed.then(
      result => {
        clearTimeout(timer);
        reject(new Error(`child closed before message ${JSON.stringify(result)}: ${output}`));
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
  void closed.catch(() => undefined);
  void message.catch(() => undefined);
  return { child, closed, message, output: () => output };
}

/** Source and freshly emitted children resolve relative to this module, never a stale dist tree. */
export function launchProviderChild(root: string, role: Role, cut: string, ingress = false, facts?: Fixture): ProviderChild {
  const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
  const entry = fileURLToPath(new URL(`./${ingress ? 'provider-reservation-restart-child' : 'interrupted-provider-recovery-child'}.${extension}`, import.meta.url));
  const args = ingress ? ['ingress', root, role, cut, ...(facts ? [JSON.stringify(facts)] : [])] : [root, role, cut];
  return superviseProviderChild(fork(entry, args, { execArgv: [], stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true }), `${role}/${cut}`);
}

export async function expectProviderMessage<K extends ProviderMessage['type']>(owned: ProviderChild, type: K): Promise<Extract<ProviderMessage, { type: K }>> {
  const message = await owned.message;
  assert.equal(message.type, type, owned.output());
  return message as Extract<ProviderMessage, { type: K }>;
}

/** Kills and awaits any started process; a never-started spawn already reported its own failure. */
export async function terminateProviderChild(owned: ProviderChild): Promise<void> {
  if (owned.child.pid === undefined) {
    await owned.closed.catch(() => undefined);
    return;
  }
  if (owned.child.exitCode === null && owned.child.signalCode === null) owned.child.kill('SIGKILL');
  await owned.closed;
}

/** Awaits every owned child before cleanup; cleanup always runs, then any termination failure surfaces. */
export async function releaseProviderFixture(children: readonly ProviderChild[], cleanup: () => void): Promise<void> {
  const settled = await Promise.allSettled(children.map(terminateProviderChild));
  cleanup();
  const failure = settled.find(result => result.status === 'rejected');
  if (failure) throw failure.reason;
}

export async function killLiveProviderChild(owned: ProviderChild): Promise<void> {
  assert.equal(owned.child.exitCode, null);
  assert.equal(owned.child.signalCode, null);
  assert.ok(owned.child.pid);
  process.kill(owned.child.pid, 0);
  assert.equal(owned.child.kill('SIGKILL'), true);
  const death = await owned.closed;
  assert.ok(death.signal === 'SIGKILL' || (process.platform === 'win32' && death.code !== null && death.code !== 0), JSON.stringify(death));
}

/** Full durable path set and content hashes, excluding only the transient lock directory. */
export function durableHashes(root: string): DurableHashes {
  const result: Record<string, string> = {};
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === 'locks') continue;
      assert.equal(entry.isSymbolicLink(), false);
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else {
        assert.ok(entry.isFile());
        result[relative(root, path)] = createHash('sha256').update(readFileSync(path)).digest('hex');
      }
    }
  };
  visit(root);
  return result;
}

/** Independent fixture oracle: 10,000 tokens/$0.50 held per scope, one reviewer iteration charged. */
export function heldLedgers(facts: Fixture): readonly BudgetLedger[] {
  return (facts.state.budgetLedgers ?? []).map(row => {
    if ((row.kind === 'tokens' || row.kind === 'cost') && (row.scope === 'task' || row.scope === 'run')) {
      const reservationId = facts.admission.budgetRefs[(row.scope === 'run' ? 2 : 0) + (row.kind === 'cost' ? 1 : 0)];
      assert.ok(reservationId);
      return { ...row, version: row.version + 1, reservations: [...row.reservations, { reservationId, keyedId: facts.request.providerRequestId, amount: row.kind === 'cost' ? 0.5 : 10000 }] };
    }
    return facts.request.role === 'reviewer' && row.kind === 'iteration' ? { ...row, consumed: row.consumed + 1, version: row.version + 2 } : row;
  });
}

export function assertRecoveryObservation(result: InterruptedProviderRecoveryResultV02, before: InterruptedAttemptObservationV02, facts: Fixture): void {
  const after = result.observation;
  assert.equal(after.claimStatus, 'uncertain');
  assert.equal(after.attemptStatus, 'uncertain');
  assert.deepEqual(after.task, before.task);
  assert.deepEqual(after.task.budgetLedgers, heldLedgers(facts));
  for (const key of ['admission', 'trustedAdmission', 'originalTask', 'claim', 'attempt'] as const) assert.deepEqual(after[key], before[key], key);
  assert.equal(after.control.activeClaimId, before.control.activeClaimId);
  assert.equal(after.control.epoch, before.control.epoch);
  assert.equal(after.control.controlVersion, before.control.controlVersion + (before.claimStatus === 'uncertain' ? 0 : 1));
  assert.equal(after.outcome.status, 'recorded-outcome');
  if (after.outcome.status !== 'recorded-outcome') assert.fail();
  const receipt = after.outcome.receipt;
  assert.equal(receipt.receiptId, `prov-out-${queryFor(facts).attemptId}`);
  assert.equal(receipt.outcome, 'uncertain');
  assert.equal(Object.hasOwn(receipt, 'observedUsage'), false);
  assert.equal(Object.hasOwn(receipt.proposedEffects.accounting, 'observedUsage'), false);
  assert.equal(receipt.proposedEffects.accounting.disposition, 'hold');
  assert.deepEqual(receipt.executorIdentity, before.attempt.executorIdentity);
  assert.deepEqual(receipt.proposedEffects.accounting.reservationRefs, before.claim.reservationRefs);
}

async function assertBlockedIngress(root: string, facts: Fixture): Promise<void> {
  let fetches = 0;
  const transport = createDeepSeekTransport({
    endpoint: 'https://api.deepseek.com/anthropic/v1/messages',
    apiKey: 'synthetic-test-only-recovery-key',
    pricing: { inputRate: 1, outputRate: 1, cacheRate: 1, overheadRate: 0, denominator: 1 },
    fetch: async () => {
      fetches += 1;
      throw new Error('FORBIDDEN_CONTROLLED_FETCH');
    },
  });
  const actor = { adapterIdentity: `provider-recovery-${facts.request.role}`, processIncarnation: `recovery-pid-${process.pid}`, fencingGeneration: 1 };
  const model = new HostModelPortV02({
    transport,
    statePort: openOwner(root, facts.state.taskId),
    executorIdentity: actor,
    currentExecutorIdentity: () => actor,
    currentDispatchAuthority: () => true,
  });
  if (facts.request.role === 'coder') {
    const result = await model.propose(facts.state, facts.evidence, facts.request, facts.admission);
    assert.equal(result.outcome, 'denied');
    assert.match(result.reason ?? '', /^CLAIM_DENIED/);
  } else {
    const reviewer = createRuntimeReviewer({ model, resolveRepoDigest: () => facts.state.repositoryRevisionDigest });
    const diff = '--- a/src/calculator.py\n+++ b/src/calculator.py\n@@ -1,2 +1,4 @@\n def divide(a, b):\n-    return a / b\n+    if b == 0:\n+        return None\n+    return a / b\n';
    assert.equal((await reviewer.review(facts.task, diff, facts.evidence, facts.request, facts.admission)).status, 'invalid');
    assert.match(reviewer.lastFailureReason ?? '', /^PROVIDER_DENIED:CLAIM_DENIED/);
  }
  assert.equal(fetches, 0);
}

/** Hashes the full durable tree immediately around one blocked public ingress call, apart from recovery replay. */
async function hashedBlockedIngress(root: string, facts: Fixture): Promise<IngressHashes> {
  const before = durableHashes(root);
  await assertBlockedIngress(root, facts);
  const after = durableHashes(root);
  assert.deepEqual(after, before, 'a blocked ingress call adds no durable write');
  return { before, after };
}

async function send(message: object): Promise<void> {
  assert.ok(Buffer.byteLength(JSON.stringify(message)) <= MAX_IPC_BYTES);
  assert.ok(process.send);
  await new Promise<void>((resolve, reject) => process.send?.(message, error => (error ? reject(error) : resolve())));
}

async function barrier(cut: string, written?: string): Promise<never> {
  await send({ type: 'barrier', pid: process.pid, phase: cut, ...(written === undefined ? {} : { written }) });
  return new Promise<never>(() => {
    /* Only the external parent terminates this live process. */
  });
}

async function main(): Promise<void> {
  const [root, role, cut] = process.argv.slice(2);
  assert.ok(root);
  assert.ok(role === 'coder' || role === 'reviewer');
  assert.ok(cut === 'receipt' || cut === 'attempt' || cut === 'claim' || cut === 'commit' || cut === 'link' || cut === 'complete');
  const facts = fixture(role);
  const query = queryFor(facts);
  const port = openOwner(root, facts.state.taskId);
  let records = 0;
  const record = port.recordOutcome.bind(port);
  port.recordOutcome = async receipt => {
    records += 1;
    const result = await record(receipt);
    // Outside the released lock: the separate lost-reply window after a full commit.
    if (cut === 'commit') await barrier(cut);
    return result;
  };
  const target =
    cut === 'receipt'
      ? `outcome-prov-out-${query.attemptId}.json`
      : cut === 'attempt'
        ? `attempt-${query.attemptId}.json`
        : cut === 'claim'
          ? basename(port.store.getClaimPath(query.taskId, query.claimId))
          : cut === 'link'
            ? `link-outcome-${query.attemptId}.json`
            : undefined;
  const write = StatePortStore.prototype.writeJson;
  let fired = false;
  StatePortStore.prototype.writeJson = async function (path, value) {
    await write.call(this, path, value);
    if (!fired && basename(path) === target) {
      fired = true;
      // The real atomic write committed; block here, inside the owner's held task lock, until killed.
      await barrier(cut, basename(path));
    }
  };
  const result = await recoverDurableInterruptedProviderAttempt(port, query);
  StatePortStore.prototype.writeJson = write;
  assert.equal(cut, 'complete', 'requested write cut must actually be reached');
  assert.ok(result);
  assert.equal(records, 1);
  const ingress = [await hashedBlockedIngress(root, facts), await hashedBlockedIngress(root, fixture(role, result.observation.task, result.observation.control.controlVersion, true))];
  await send({ type: 'recovered', pid: process.pid, result, records, ingress });
  process.disconnect();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.on('message', () => {
    /* Keep IPC alive at the parent-owned barrier. */
  });
  main().catch(error => {
    console.error(error);
    process.exitCode = 1;
    process.disconnect();
  });
}
