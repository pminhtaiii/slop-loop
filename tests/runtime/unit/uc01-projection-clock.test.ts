import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BudgetTracker } from '../../../src/persistence/accounting.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { UC01AccountingAdapter } from '../../../src/persistence/adapters/uc01-adapter.ts';
import { createUC04AccountingProjection } from '../../../src/uc01/shared-adapters.ts';
import { fixtureLimits } from '../../../src/uc01/contracts.ts';
import type { OperationContext } from '../../../src/uc01/assess.ts';
import { operationContextDigest } from '../support/uc01/ports.ts';

const context: OperationContext = {
  taskId: 'clock-task',
  runId: 'run',
  invocationId: 'invocation',
  repositoryId: 'repo',
  workspaceId: 'workspace',
  repositorySnapshotDigest: 'a'.repeat(64),
  configId: 'config',
  configVersion: '1',
  policyId: 'policy',
  policyVersion: '1',
  operationId: 'operation',
  requestId: 'request',
  accountingRef: 'account',
  deadlineEpochMs: 1000,
  limits: fixtureLimits,
};
const ceiling = { inputTokens: 100, outputTokens: 50, totalTokens: 150, costUnits: 3, pricingId: 'pricing' };
const admission = { kind: 'admitted' as const, admissionRef: 'admission', requestId: context.requestId, contextDigest: operationContextDigest(context) };
function tracker() {
  return new BudgetTracker([
    { scope: 'task', kind: 'tokens', limit: 1000, consumed: 0, reservations: [], configurationId: 'config', version: 1 },
    { scope: 'task', kind: 'cost', limit: 20, consumed: 0, reservations: [], configurationId: 'config', version: 1 },
  ]);
}
const timeout = { kind: 'failure', status: 'timeout', reasonCode: 'deadline-exceeded', eventRef: 'uc04-accounting' };

test('shared projection translates expiry during durable restore to timeout without new holds', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'uc01-projection-clock-'));
  let now = 100;
  class AdvanceDuringRestore extends DurableStore {
    override async loadBudgetJournal(taskId: string) {
      const journal = await super.loadBudgetJournal(taskId);
      now = 1100;
      return journal;
    }
  }
  const store = new AdvanceDuringRestore(directory),
    budget = tracker();
  const projection = createUC04AccountingProjection(new UC01AccountingAdapter(budget, store, undefined, () => now), context, () => now);
  try {
    assert.deepEqual(await projection.reserve(context, admission, ceiling), timeout);
    assert.equal(budget.getAvailable('task', 'tokens'), 1000);
    assert.equal(budget.getAvailable('task', 'cost'), 20);
    assert.equal(await store.loadBudgetJournal(context.taskId), null);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('an earlier projection clock cannot override the configured accounting owner deadline', async () => {
  const budget = tracker();
  const projection = createUC04AccountingProjection(new UC01AccountingAdapter(budget, undefined, undefined, () => 2000), context, () => 100);
  assert.deepEqual(await projection.reserve(context, admission, ceiling), timeout);
  assert.equal(budget.getAvailable('task', 'tokens'), 1000);
  assert.equal(budget.getConsumed('task', 'tokens'), 0);
});
