import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DurableStore as SourceDurableStore } from '../../../src/persistence/store.ts';

test('UC-04: Standalone Benchmark & Evaluation Runner', async t => {
  await t.test('executes 20 scenarios with 100% success rate and zero budget leakage', async () => {
    const scriptPath = resolve(process.cwd(), 'scripts/eval/uc04-eval.mjs');
    const { runBenchmark } = (await import(pathToFileURL(scriptPath).href)) as {
      runBenchmark: () => Promise<{
        evidenceTier: string;
        processTerminationExercised: boolean;
        runtimeAcceptance: string;
        metrics: {
          totalScenarios: number;
          successfulRecoveries: number;
          recoverySuccessRate: string;
          totalBudgetLoss: number;
          budgetLeakageRate: string;
          contextCompaction: {
            tokensSaved: number;
          };
        };
        scenarios: { workerPid: number; killSignal: string }[];
      }>;
    };

    const report = await runBenchmark();

    assert.equal(report.evidenceTier, 'real-subprocess-crash');
    assert.equal(report.processTerminationExercised, true);
    assert.equal(report.runtimeAcceptance, 'foundation-subprocess-verified');
    for (const s of report.scenarios) {
      assert.notEqual(s.workerPid, process.pid);
      assert.equal(s.killSignal, 'SIGKILL');
    }

    assert.equal(report.metrics.totalScenarios, 20);
    assert.equal(report.metrics.successfulRecoveries, 20);
    assert.equal(report.metrics.recoverySuccessRate, '100.0%');
    assert.equal(report.metrics.totalBudgetLoss, 0);
    assert.equal(report.metrics.budgetLeakageRate, '0.00%');
    assert.ok(report.metrics.contextCompaction.tokensSaved > 0);
    assert.ok(report.scenarios.length === 20);

    // Verify written report file
    const fileContent = await readFile('docs/verification/uc04-benchmark-results.json', 'utf8');
    const parsed = JSON.parse(fileContent);
    assert.equal(parsed.metrics.recoverySuccessRate, '100.0%');
  });

  await t.test('reports lost original consumption against the seeded exposure after reopen', async context => {
    const scriptPath = resolve(process.cwd(), 'scripts/eval/uc04-eval.mjs');
    const { runBenchmark } = (await import(pathToFileURL(scriptPath).href)) as {
      runBenchmark: () => Promise<{
        metrics: { totalBudgetLoss: number; successfulRecoveries: number };
        scenarios: { type: string; success: boolean; expectedTokenExposure: number; observedTokenExposure: number; budgetLoss: number }[];
      }>;
    };
    // The .mjs benchmark executes the source store in both source/emitted layouts.
    const { DurableStore } = (await import(pathToFileURL(resolve(process.cwd(), 'src/persistence/store.ts')).href)) as { DurableStore: typeof SourceDurableStore };
    const originalLoad = DurableStore.prototype.loadBudgetJournal;
    const faultyLoad = context.mock.method(DurableStore.prototype, 'loadBudgetJournal', async function (this: InstanceType<typeof DurableStore>, taskId: string) {
      const journal = await originalLoad.call(this, taskId);
      if (!journal?.ledgers.some(ledger => ledger.reservations.some(reservation => reservation.reservationId.startsWith('res-pending-')))) return journal;
      return { ...journal, ledgers: journal.ledgers.map(ledger => ({ ...ledger, consumed: 0 })) };
    });
    try {
      const report = await runBenchmark();
      const settlements = report.scenarios.filter(scenario => scenario.type === 'crash-during-settlement');
      assert.equal(settlements.length, 6);
      for (const scenario of settlements) {
        assert.equal(scenario.expectedTokenExposure, 2800, 'the oracle must retain the original 2000 consumed plus 800 reserved');
        assert.equal(scenario.observedTokenExposure, 800);
        assert.equal(scenario.budgetLoss, 2000, 'lost original consumption must not disappear from the metric');
        assert.equal(scenario.success, false);
      }
      assert.equal(report.metrics.totalBudgetLoss, 12000);
      assert.equal(report.metrics.successfulRecoveries, 14);
    } finally {
      faultyLoad.mock.restore();
      await runBenchmark();
    }
  });
});
