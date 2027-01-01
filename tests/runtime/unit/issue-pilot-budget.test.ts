import assert from 'node:assert/strict';
import test from 'node:test';
import { createPilotBudget } from '../../../src/runtime/issue-pilot-budget.ts';

for (const source of ['remaining', 'session', 'parent'] as const) {
  test(`pilot classifies ${source} abort and retains the unsettled reservation`, async t => {
    const session = new AbortController();
    const remaining = new AbortController();
    const parent = new AbortController();
    // Control which deadline fires first, independently of host timer resolution.
    const timers = [session, remaining];
    t.mock.method(AbortSignal, 'timeout', () => timers.shift()?.signal);
    const budget = createPilotBudget({
      released: true,
      rehearsed: true,
      credentials: true,
      models: true,
      docker: true,
      maxCalls: 5,
      maxMs: 60000,
      maxMicroUsd: 10,
      freeOnly: false,
      prices: { owner: { input: 1000000, output: 2000000 } },
    });
    const bound = { input: 1, output: 1 };
    const pending = budget.dispatch('owner', bound, parent.signal, () => Promise.withResolvers<never>().promise);
    const controller = { session, remaining, parent }[source];
    controller.abort();
    await assert.rejects(pending, source === 'parent' ? /pilot cancelled/ : /pilot deadline/);
    assert.equal(budget.snapshot().unknown, true);
    assert.equal(budget.snapshot().reservedMicroUsd, 3);
    await assert.rejects(
      budget.dispatch('owner', bound, new AbortController().signal, () => assert.fail('unexpected dispatch')),
      /limit|deadline/,
    );
    assert.equal(budget.snapshot().calls, 1);
  });
}
