/** Recovery-only child: owner writes are real; barriers unwind locks before parent inspection. */
import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { basename } from 'node:path';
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

interface Message {
  readonly type: string;
  readonly pid: number;
  readonly phase?: string;
  readonly result?: InterruptedProviderRecoveryResultV02;
  readonly fetches?: number;
  readonly begins?: number;
  readonly confirmations?: number;
  readonly outcomes?: number;
  readonly usage?: unknown;
}

/** Source and freshly emitted children resolve relative to this module, never a stale dist tree. */
export function launchProviderChild(root: string, role: Role, cut: string, ingress = false, facts?: Fixture): ProviderChild {
  const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
  const entry = fileURLToPath(new URL(`./${ingress ? 'provider-reservation-restart-child' : 'interrupted-provider-recovery-child'}.${extension}`, import.meta.url));
  const args = ingress ? ['ingress', root, role, cut, ...(facts ? [JSON.stringify(facts)] : [])] : [root, role, cut];
  const child = fork(entry, args, { execArgv: [], stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
  let output = '';
  for (const stream of [child.stdout, child.stderr])
    stream?.on('data', (chunk: Buffer) => {
      output = (output + chunk.toString('utf8')).slice(-16384);
    });
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  const message = new Promise<Message>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`child IPC timeout ${role}/${cut}: ${output}`)), 10000);
    child.once('message', (value: unknown) => {
      clearTimeout(timer);
      if (!value || typeof value !== 'object' || Array.isArray(value) || Buffer.byteLength(JSON.stringify(value)) > 192 * 1024) return reject(new Error('invalid bounded IPC'));
      resolve(value as Message);
    });
    void closed.then(result => {
      clearTimeout(timer);
      reject(new Error(`child closed before message ${JSON.stringify(result)}: ${output}`));
    }, reject);
  });
  void closed.catch(() => undefined);
  void message.catch(() => undefined);
  return { child, closed, message, output: () => output };
}

export interface ProviderChild {
  readonly child: ChildProcess;
  readonly closed: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  readonly message: Promise<Message>;
  readonly output: () => string;
}

export async function terminateProviderChild(owned: ProviderChild): Promise<void> {
  if (owned.child.exitCode === null && owned.child.signalCode === null) owned.child.kill('SIGKILL');
  await owned.closed;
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

async function send(message: object): Promise<void> {
  assert.ok(Buffer.byteLength(JSON.stringify(message)) <= 192 * 1024);
  assert.ok(process.send);
  await new Promise<void>((resolve, reject) => process.send?.(message, error => (error ? reject(error) : resolve())));
}

async function barrier(cut: string): Promise<never> {
  await send({ type: 'barrier', pid: process.pid, phase: cut });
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
  const stopped = new Error('CONTROLLED_COMMITTED_WRITE_CUT');
  let fired = false;
  let records = 0;
  const record = port.recordOutcome.bind(port);
  port.recordOutcome = async receipt => {
    records += 1;
    const result = await record(receipt);
    if (cut === 'commit') await barrier(cut);
    return result;
  };
  const write = StatePortStore.prototype.writeJson;
  StatePortStore.prototype.writeJson = async function (path, value) {
    await write.call(this, path, value);
    const name = basename(path);
    const target =
      cut === 'receipt'
        ? `outcome-prov-out-${query.attemptId}.json`
        : cut === 'attempt'
          ? `attempt-${query.attemptId}.json`
          : cut === 'claim'
            ? basename(this.store.getClaimPath(query.taskId, query.claimId))
            : cut === 'link'
              ? `link-outcome-${query.attemptId}.json`
              : undefined;
    if (!fired && name === target) {
      fired = true;
      // Reject only after the real atomic write; owner finally releases its lock before IPC.
      throw stopped;
    }
  };
  try {
    const result = await recoverDurableInterruptedProviderAttempt(port, query);
    assert.equal(cut, 'complete', 'requested write cut must actually be reached');
    assert.ok(result);
    assert.equal(records, 1);
    await assertBlockedIngress(root, facts);
    await assertBlockedIngress(root, fixture(role, result.observation.task, result.observation.control.controlVersion, true));
    await send({ type: 'recovered', pid: process.pid, result, records });
  } catch (error: unknown) {
    if (error !== stopped) throw error;
    await barrier(cut);
  } finally {
    StatePortStore.prototype.writeJson = write;
  }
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
