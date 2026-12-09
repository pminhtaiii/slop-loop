/** Actual store/process hold proof; admission and production transport fetch remain controlled. */
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { BudgetLedger, TaskState } from '../../../src/contracts/foundation/uc03.ts';
import { DurableStatePortV02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { authorityFor } from '../../../src/persistence/adapters/state-port-v02-admission.ts';
import { StatePortStore } from '../../../src/persistence/adapters/state-port-v02-storage.ts';
import type { InterruptedAttemptObservationV02 } from '../../../src/persistence/adapters/state-port-v02-interrupted-attempt.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { fixture, openOwner, queryFor, type Cut, type Fixture, type Role } from '../support/uc03/provider-reservation-restart-child.ts';

interface Message {
  readonly type: string;
  readonly pid: number;
  readonly phase?: Cut;
  readonly fetches: number;
  readonly begins?: number;
  readonly confirmations?: number;
  readonly outcomes?: number;
  readonly actor?: { readonly adapterIdentity: string; readonly processIncarnation: string; readonly fencingGeneration: number };
  readonly usage?: unknown;
  readonly observation?: InterruptedAttemptObservationV02;
  readonly fresh?: Fixture;
}

function launch(mode: 'ingress' | 'restore', root: string, role: Role, cut: Cut, facts?: Fixture) {
  const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
  const entry = fileURLToPath(new URL(`../support/uc03/provider-reservation-restart-child.${extension}`, import.meta.url));
  const child = fork(entry, [mode, root, role, cut, ...(facts ? [JSON.stringify(facts)] : [])], { execArgv: [], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let output = '';
  for (const stream of [child.stdout, child.stderr])
    stream?.on('data', (chunk: Buffer) => {
      output = (output + chunk.toString('utf8')).slice(-16384);
    });
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveClose, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolveClose({ code, signal }));
  });
  // Attach before any child message; one message per child, with an explicit finite deadline.
  const message = new Promise<Message>((resolveMessage, reject) => {
    const timer = setTimeout(() => reject(new Error(`child IPC timeout: ${mode}/${role}/${cut}; ${output}`)), 10000);
    child.once('message', (value: unknown) => {
      clearTimeout(timer);
      assert.ok(value && typeof value === 'object' && !Array.isArray(value));
      assert.ok(Buffer.byteLength(JSON.stringify(value)) <= 192 * 1024);
      resolveMessage(value as Message);
    });
    void closed.then(result => {
      clearTimeout(timer);
      reject(new Error(`child closed before message: ${JSON.stringify(result)}; ${output}`));
    }, reject);
  });
  // Cleanup may await close after a failed IPC wait. Observe both promises immediately.
  void message.catch(() => undefined);
  void closed.catch(() => undefined);
  return { child, closed, message, output: () => output };
}

type Child = ReturnType<typeof launch>;

async function terminate(owned: Child): Promise<void> {
  if (owned.child.exitCode === null && owned.child.signalCode === null) owned.child.kill('SIGKILL');
  await owned.closed;
}

function hashes(root: string): Record<string, string> {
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

function cleanup(root: string): void {
  const target = realpathSync(root);
  const within = relative(realpathSync(tmpdir()), target);
  assert.ok(within && !within.startsWith('..') && !within.includes(':') && !resolve(within).endsWith(':'));
  assert.ok(basename(target).startsWith('uc03-provider-holds-'));
  rmSync(target, { recursive: true, force: true });
}

async function seed(root: string, facts: Fixture): Promise<DurableStatePortV02> {
  const store = new DurableStore(root);
  await store.init();
  const port = new DurableStatePortV02({
    store,
    taskId: facts.state.taskId,
    initialControl: { controlVersion: facts.admission.expectedControlVersion, epoch: facts.admission.expectedEpoch, activeAuthorityRef: authorityFor(facts.admission) },
  });
  await port.transition(facts.state, 0);
  return port;
}

/** Independent ledger oracle: the fixture reserves 10,000 tokens/$0.50; 100+25 usage costs $0.000125. */
function expectedLedgers(facts: Fixture, settled: boolean): readonly BudgetLedger[] {
  return (facts.state.budgetLedgers ?? []).map(row => {
    if ((row.scope === 'task' || row.scope === 'run') && (row.kind === 'tokens' || row.kind === 'cost')) {
      const index = (row.scope === 'run' ? 2 : 0) + (row.kind === 'cost' ? 1 : 0);
      const reservationId = facts.admission.budgetRefs[index];
      assert.ok(reservationId);
      return {
        ...row,
        version: row.version + (settled ? 2 : 1),
        consumed: row.consumed + (settled ? (row.kind === 'cost' ? 0.000125 : 125) : 0),
        reservations: [...row.reservations, ...(settled ? [] : [{ reservationId, keyedId: facts.request.providerRequestId, amount: row.kind === 'cost' ? 0.5 : 10000 }])],
      };
    }
    if (facts.request.role === 'reviewer' && row.kind === 'iteration') return { ...row, consumed: row.consumed + 1, version: row.version + 2 };
    return row;
  });
}

function remaining(state: TaskState): readonly number[] {
  return (state.budgetLedgers ?? []).filter(row => row.kind === 'tokens' || row.kind === 'cost').map(row => row.limit - row.consumed - row.reservations.reduce((sum, item) => sum + item.amount, 0));
}

async function observe(port: DurableStatePortV02, facts: Fixture, cut: Cut, barrier: Message): Promise<InterruptedAttemptObservationV02> {
  const query = queryFor(facts);
  const observed = await port.readInterruptedAttempt(query);
  assert.ok(observed);
  assert.equal(observed.outcome.status, 'no-outcome');
  assert.deepEqual(observed.admission, facts.admission, 'entire request/config/pricing/admission/bounds identity');
  assert.deepEqual(observed.originalTask, facts.state, 'entire original task/goal/criteria/checks/limits');
  assert.deepEqual(observed.task, { ...facts.state, budgetLedgers: expectedLedgers(facts, false) });
  assert.equal(observed.claimStatus, cut === 'R' ? 'attempting' : 'dispatched');
  assert.equal(observed.attemptStatus, observed.claimStatus);
  assert.equal(observed.claim.claimId, query.claimId);
  assert.equal(observed.attempt.attemptId, query.attemptId);
  assert.equal(observed.attempt.status, 'attempting', 'immutable original receipt stays attempting');
  assert.deepEqual(observed.attempt.executorIdentity, { ...barrier.actor, payloadDigest: facts.admission.requestContentDigest });
  assert.equal(observed.control.controlVersion, facts.admission.expectedControlVersion + (cut === 'R' ? 2 : 3));
  assert.equal(observed.control.epoch, facts.admission.expectedEpoch);
  assert.equal(observed.control.activeClaimId, query.claimId);
  assert.equal(observed.control.mode, 'runnable');
  assert.equal(await port.readOpenOutcome(query.attemptId), null);
  const storage = new StatePortStore(port.store, facts.state.taskId);
  await storage.locked(facts.state.taskId, async () => {
    const claim = await storage.readClaim(facts.state.taskId, query.claimId);
    const attempt = await storage.readAttempt(facts.state.taskId, query.attemptId);
    assert.ok(claim && attempt);
    assert.deepEqual(claim.trustedAdmissionContext, observed.trustedAdmission);
    assert.deepEqual(claim.taskSnapshot, facts.state);
    assert.equal(claim.dispatchConfirmed === true, cut !== 'R');
    assert.equal(attempt.dispatchConfirmed === true, cut !== 'R');
    const names = readdirSync(join(port.store.claimDir, facts.state.taskId, 'v02'));
    assert.deepEqual(
      names.filter(name => /^(outcome-|link-outcome-|recovery-|recon|fence|closure)/u.test(name)),
      [],
    );
  });
  return observed;
}

async function control(root: string, role: Role, children: Child[], facts = fixture(role)): Promise<void> {
  const port = await seed(root, facts);
  const caller = launch('ingress', root, role, 'control', facts);
  children.push(caller);
  const message = await caller.message;
  assert.equal(message.type, 'settled', caller.output());
  assert.equal(message.pid, caller.child.pid);
  assert.deepEqual(await caller.closed, { code: 0, signal: null }, caller.output());
  assert.equal(message.fetches, 1);
  assert.equal(message.outcomes, 1);
  const state = await port.loadTask(facts.state.taskId);
  assert.ok(state);
  assert.deepEqual(state.budgetLedgers, expectedLedgers(facts, true));
  const storage = new StatePortStore(port.store, facts.state.taskId);
  const query = queryFor(facts);
  const claim = await storage.readClaim(facts.state.taskId, query.claimId);
  const attempt = await storage.readAttempt(facts.state.taskId, query.attemptId);
  assert.equal(claim?.status, 'settled');
  assert.equal(attempt?.status, 'settled');
  const outcome = await storage.readOutcome(facts.state.taskId, `prov-out-${query.attemptId}`);
  assert.ok(outcome && outcome.subjectKind === 'provider-request');
  assert.equal(outcome.outcome, 'observed');
  assert.deepEqual(outcome.observedUsage, { inputTokens: 100, outputTokens: 25, billableTokens: 125, costUsd: 0.000125 });
  for (const row of state.budgetLedgers ?? []) {
    if (row.kind === 'tokens' || row.kind === 'cost') assert.equal(row.reservations.filter(item => item.keyedId === facts.request.providerRequestId).length, 0);
  }
}

for (const role of ['coder', 'reviewer'] as const) {
  for (const cut of ['R', 'D', 'U'] as const) {
    test(`${role} ${cut}: killed provider caller retains charged exact durable identity and refuses replay`, { timeout: 20000 }, async t => {
      const root = mkdtempSync(join(tmpdir(), 'uc03-provider-holds-'));
      const children: Child[] = [];
      try {
        const storeRoot = join(root, 'interrupted');
        const facts = fixture(role);
        await seed(storeRoot, facts);
        const a = launch('ingress', storeRoot, role, cut);
        children.push(a);
        const barrier = await a.message;
        assert.equal(barrier.type, 'barrier', a.output());
        assert.equal(barrier.phase, cut);
        assert.equal(barrier.pid, a.child.pid);
        assert.equal(barrier.begins, 1);
        assert.equal(barrier.fetches, cut === 'R' ? 0 : 1);
        assert.equal(barrier.confirmations, cut === 'R' ? 0 : 1);
        assert.equal(barrier.outcomes, cut === 'U' ? 1 : 0);
        if (cut === 'U') assert.deepEqual(barrier.usage, { inputTokens: 100, outputTokens: 25, billableTokens: 125, costUsd: 0.000125 });
        const port = openOwner(storeRoot, facts.state.taskId);
        const before = await observe(port, facts, cut, barrier);
        const dataBefore = hashes(storeRoot);
        assert.equal(a.child.exitCode, null);
        assert.equal(a.child.signalCode, null);
        process.kill(barrier.pid, 0);
        assert.equal(a.child.kill('SIGKILL'), true);
        const death = await a.closed;
        assert.ok(death.signal === 'SIGKILL' || (process.platform === 'win32' && death.code !== null && death.code !== 0), JSON.stringify(death));
        const b = launch('restore', storeRoot, role, cut);
        children.push(b);
        const restored = await b.message;
        assert.equal(restored.type, 'restored', b.output());
        assert.equal(restored.pid, b.child.pid);
        assert.notEqual(restored.pid, barrier.pid);
        assert.deepEqual(await b.closed, { code: 0, signal: null }, b.output());
        assert.deepEqual(restored.observation, before);
        assert.deepEqual(hashes(storeRoot), dataBefore, 'death, fresh owners, repeated E1 and both refusals write no durable data');
        assert.ok(restored.observation);
        assert.deepEqual(remaining(restored.observation.task), remaining(before.task), 'charged allowance never increases');
        assert.ok(restored.fresh);
        // Exactly the refused fresh envelope/state/control, in a separate store lacking active claim/history.
        await control(join(root, 'matched-current'), role, children, restored.fresh);
        t.diagnostic(JSON.stringify({ tier: 'actual selected store and OS processes; controlled admission/fetch', role, cut, pidA: barrier.pid, pidB: restored.pid, death, hashes: dataBefore }));
      } finally {
        await Promise.all(children.map(terminate));
        cleanup(root);
      }
    });
  }
  test(`${role}: matched no-kill provider control settles exact synthetic usage once`, { timeout: 15000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'uc03-provider-holds-'));
    const children: Child[] = [];
    try {
      await control(join(root, 'control'), role, children);
    } finally {
      await Promise.all(children.map(terminate));
      cleanup(root);
    }
  });
}
