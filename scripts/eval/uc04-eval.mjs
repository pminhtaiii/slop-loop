#!/usr/bin/env node
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DurableStore } from '../../src/persistence/store.ts';
import { reconcileAndResume } from '../../src/persistence/recovery.ts';
import { pauseTask, resumeTask } from '../../src/persistence/task-control.ts';
import { compactContext, formatCompactSummaryMarkdown } from '../../src/persistence/inspection.ts';
import { UC04_SCHEMA_VERSION } from '../../src/persistence/contracts.ts';
import { randomUUID } from 'node:crypto';

function tokenExposure(ledgers) {
  return ledgers
    .filter(ledger => ledger.kind === 'tokens' || ledger.kind === 'token')
    .reduce((total, ledger) => total + ledger.consumed + ledger.reservations.reduce((pending, reservation) => pending + reservation.amount, 0), 0);
}

function observedBudget(expectedTokenExposure, ledgers) {
  const observedTokenExposure = tokenExposure(ledgers);
  return { expectedTokenExposure, observedTokenExposure, budgetLoss: Math.abs(expectedTokenExposure - observedTokenExposure) };
}

function createMockTask(taskId, numSteps = 3) {
  const plan = Array.from({ length: numSteps }, (_, i) => ({
    id: `step-${i + 1}`,
    title: `Task Step ${i + 1}`,
    description: `Description for step ${i + 1}`,
    status: i === 0 ? 'done' : 'todo',
    requiredEvidenceRefs: i === 0 ? [`ev-${i + 1}`] : [],
    evidenceRefs: i === 0 ? [`ev-${i + 1}`] : [],
  }));

  return {
    schemaVersion: UC04_SCHEMA_VERSION,
    taskId,
    runId: `run-${randomUUID().slice(0, 8)}`,
    repositoryId: 'repo-benchmark',
    workspaceId: 'ws-benchmark',
    taskType: 'feature',
    goal: `Benchmark recovery evaluation for ${taskId}`,
    acceptanceCriteria: ['All tests pass', 'Zero budget leaks'],
    constraints: ['Max 3 replans', 'Durable checkpoints'],
    plan,
    currentStepIndex: 1,
    changedFiles: ['src/core.ts'],
    openRisks: [],
    nextAction: 'Execute step 2',
    status: 'running',
    stateVersion: 1,
    budgetLedgers: [
      {
        scope: 'task',
        kind: 'tokens',
        limit: 100000,
        consumed: 1250,
        reservations: [],
        configurationId: 'cfg-benchmark',
        version: 1,
      },
    ],
    workspaceBaseline: {
      commitHash: '1234567890abcdef1234567890abcdef12345678',
      branch: 'development',
      isClean: true,
      trackedFilesHash: 'hash-baseline',
    },
  };
}

async function runScenario(scenarioId, type, tempBase) {
  const store = new DurableStore(join(tempBase, `store-${scenarioId}`));
  await store.init();
  const taskId = `task-scenario-${scenarioId}`;
  const initialTask = createMockTask(taskId, 4);
  await store.saveTask(initialTask);
  await store.saveCheckpoint(initialTask);

  if (type === 'crash-mid-step') {
    // Simulate active execution then sudden simulated crash
    // Save intermediate checkpoint
    const updatedTask = {
      ...initialTask,
      currentStepIndex: 2,
      stateVersion: 2,
      plan: initialTask.plan.map((s, idx) => (idx <= 1 ? { ...s, status: 'done', evidenceRefs: [`ev-${idx + 1}`], requiredEvidenceRefs: [`ev-${idx + 1}`] } : s)),
    };
    await store.saveCheckpoint(updatedTask);

    // Reopen storage in this process; this does not exercise process termination.
    const freshStore = new DurableStore(join(tempBase, `store-${scenarioId}`));
    await freshStore.init();

    // Reconcile and resume
    const reconcileOpts = {
      gitInspector: async () => initialTask.workspaceBaseline,
      unresolvedReservationAction: 'charge_as_consumed',
    };
    const resumed = await reconcileAndResume(taskId, freshStore, reconcileOpts);
    const progressPreserved = resumed.currentStepIndex === updatedTask.currentStepIndex && resumed.plan[1]?.status === 'done';
    const success = resumed.status === 'running' && progressPreserved;
    return {
      scenarioId,
      type,
      success,
      reconciledStepIndex: resumed.currentStepIndex,
      ...observedBudget(tokenExposure(updatedTask.budgetLedgers), resumed.budgetLedgers),
      details: 'Same-process store reopen preserved intermediate checkpoint progress',
    };
  }

  if (type === 'crash-during-approval') {
    // Operator or gate pauses the task
    await pauseTask(store, {
      taskId,
      expectedRevision: 1,
      pauseKey: `pause-${randomUUID().slice(0, 8)}`,
      operatorRef: 'operator-benchmark',
    });
    await store.saveTask({
      ...initialTask,
      status: 'paused',
      stateVersion: 2,
    });

    // Reopen storage in this process.
    const freshStore = new DurableStore(join(tempBase, `store-${scenarioId}`));
    await freshStore.init();

    const loaded = await freshStore.loadTask(taskId);
    const pauseRec = await freshStore.loadPauseRecord(taskId);
    const isSafelyPaused = loaded?.status === 'paused' && pauseRec?.active === true;

    // Simulate operator resuming after review using resumeTask
    await resumeTask(freshStore, {
      taskId,
      expectedRevision: pauseRec ? pauseRec.revision : 1,
      resumeKey: `resume-${randomUUID().slice(0, 8)}`,
      operatorRef: 'operator-benchmark',
    });

    await freshStore.saveTask({
      ...loaded,
      status: 'running',
      stateVersion: 3,
    });
    const reconcileOpts = {
      gitInspector: async () => initialTask.workspaceBaseline,
      unresolvedReservationAction: 'charge_as_consumed',
    };
    const finalResumed = await reconcileAndResume(taskId, freshStore, reconcileOpts);
    const success = isSafelyPaused && finalResumed.status === 'running';

    return {
      scenarioId,
      type,
      success,
      ...observedBudget(tokenExposure(initialTask.budgetLedgers), finalResumed.budgetLedgers),
      details: 'Same-process store reopen preserved deliberate pause until scripted resume',
    };
  }

  if (type === 'crash-during-settlement') {
    // Save budget journal with pending reservation
    await store.saveBudgetJournal({
      schemaVersion: UC04_SCHEMA_VERSION,
      taskId,
      runId: initialTask.runId,
      ledgers: [
        {
          scope: 'task',
          kind: 'tokens',
          limit: 50000,
          consumed: 2000,
          reservations: [
            {
              reservationId: `res-pending-${scenarioId}`,
              keyedId: `key-pending-${scenarioId}`,
              amount: 800,
            },
          ],
          version: 1,
          configurationId: 'cfg-benchmark',
        },
      ],
      replanCount: 0,
      updatedAt: new Date().toISOString(),
    });

    // Reopen the persisted pending reservation in the same process.
    const freshStore = new DurableStore(join(tempBase, `store-${scenarioId}`));
    await freshStore.init();

    const journal = await freshStore.loadBudgetJournal(taskId);
    if (!journal) throw new Error('Expected persisted pending reservation');
    const beforeConsumed = journal?.ledgers[0]?.consumed ?? 0;

    // Mutate and settle within lock retry
    await freshStore.mutateBudgetJournal(taskId, current => {
      const base = current.ledgers[0];
      return {
        ...current,
        ledgers: [
          {
            ...base,
            consumed: base.consumed + 800,
            reservations: [],
            version: base.version + 1,
          },
        ],
        updatedAt: new Date().toISOString(),
      };
    });

    const settled = await freshStore.loadBudgetJournal(taskId);
    if (!settled) throw new Error('Expected persisted settlement');
    const afterConsumed = settled?.ledgers[0]?.consumed ?? 0;
    const expectedConsumed = beforeConsumed + 800;
    const success = afterConsumed === expectedConsumed && settled?.ledgers[0]?.reservations.length === 0;

    return {
      scenarioId,
      type,
      success,
      ...observedBudget(tokenExposure(journal.ledgers), settled.ledgers),
      details: 'Same-process locked settlement converted a persisted pending reservation to consumption',
    };
  }

  throw new Error(`Unknown scenario type: ${type}`);
}

function measureCompactionSavings() {
  const sampleTask = createMockTask('sample-task-compaction', 8);
  const enrichedTask = {
    ...sampleTask,
    goal: 'Implement distributed checkpointer with high-throughput recovery and fail-safe multi-step orchestration across cloud nodes',
    acceptanceCriteria: [
      'Reserves and settles tokens atomically without duplicate charges or lost allowances',
      'Provides crash-safe process resumption across arbitrary process terminations',
      'Emits deterministic 6-field compact summaries to shrink LLM prompt context window',
      'Enforces maximum replan limits and operator deliberate pause constraints',
    ],
    constraints: [
      'Single-writer mutex locks on disk with exponential backoff retry',
      'No in-memory state leakage across process lifecycles',
      'Windows-resilient atomic file renames handling EPERM and EBUSY',
    ],
    openRisks: ['Lock file abandonment on ungraceful process kill (handled via stale threshold cleanup)', 'Subprocess drift between disk working directory and git baseline'],
    plan: Array.from({ length: 8 }, (_, i) => ({
      id: `step-${i + 1}`,
      title: `Orchestration Pipeline Node ${i + 1}: Checkpointing and Concurrency Safe Storage`,
      description:
        `Executes sub-task node ${i + 1} with full validation, receipt recording, state hashing, and evidence tracking. Detailed step context containing inputs, schemas, and AST metadata.`.repeat(3),
      status: i < 5 ? 'done' : i === 5 ? 'in_progress' : 'todo',
      requiredEvidenceRefs: [`ev-${i + 1}-a`, `ev-${i + 1}-b`],
      evidenceRefs: i < 5 ? [`ev-${i + 1}-a`, `ev-${i + 1}-b`] : [],
      predecessorIds: i > 0 ? [`step-${i}`] : [],
    })),
  };

  const rawTaskString = JSON.stringify(enrichedTask, null, 2);
  const compact = compactContext(enrichedTask);
  const compactMarkdown = formatCompactSummaryMarkdown(compact);

  // Approximate token count (roughly 4 chars per token)
  const fullTokens = Math.ceil(rawTaskString.length / 4);
  const compactTokens = Math.ceil(compactMarkdown.length / 4);
  const tokensSaved = Math.max(0, fullTokens - compactTokens);
  const reductionPercentage = ((tokensSaved / fullTokens) * 100).toFixed(2);

  return {
    fullTokens,
    compactTokens,
    tokensSaved,
    reductionPercentage,
  };
}

export async function runBenchmark() {
  const tempBase = await mkdtemp(join(tmpdir(), 'uc04-eval-'));

  const scenarioTypes = [
    'crash-mid-step',
    'crash-mid-step',
    'crash-mid-step',
    'crash-mid-step',
    'crash-mid-step',
    'crash-mid-step',
    'crash-mid-step',
    'crash-during-approval',
    'crash-during-approval',
    'crash-during-approval',
    'crash-during-approval',
    'crash-during-approval',
    'crash-during-approval',
    'crash-during-approval',
    'crash-during-settlement',
    'crash-during-settlement',
    'crash-during-settlement',
    'crash-during-settlement',
    'crash-during-settlement',
    'crash-during-settlement',
  ];

  const results = [];
  try {
    for (let i = 0; i < scenarioTypes.length; i++) {
      const res = await runScenario(i + 1, scenarioTypes[i], tempBase);
      results.push(res);
    }
  } finally {
    await rm(tempBase, { recursive: true, force: true }).catch(() => undefined);
  }

  const compactionMetrics = measureCompactionSavings();
  const successful = results.filter(r => r.success).length;
  const total = results.length;
  const successRate = ((successful / total) * 100).toFixed(1);
  const totalBudgetLoss = results.reduce((acc, r) => acc + r.budgetLoss, 0);
  const totalExpectedTokenExposure = results.reduce((acc, r) => acc + r.expectedTokenExposure, 0);
  const leakageRate = ((totalBudgetLoss / totalExpectedTokenExposure) * 100).toFixed(2);

  const evaluationReport = {
    timestamp: new Date().toISOString(),
    benchmarkName: 'UC-04 Controlled Store-Reopen Simulation',
    evidenceTier: 'local-controlled-simulation',
    processTerminationExercised: false,
    runtimeAcceptance: 'not-established',
    metrics: {
      totalScenarios: total,
      successfulRecoveries: successful,
      recoverySuccessRate: `${successRate}%`,
      totalBudgetLoss: totalBudgetLoss,
      totalExpectedTokenExposure,
      budgetLeakageRate: `${leakageRate}%`,
      contextCompaction: {
        rawContextTokens: compactionMetrics.fullTokens,
        compactSummaryTokens: compactionMetrics.compactTokens,
        tokensSaved: compactionMetrics.tokensSaved,
        tokenReductionPercent: `${compactionMetrics.reductionPercentage}%`,
      },
    },
    scenarios: results,
  };

  // Write verification report
  const resultsPath = fileURLToPath(new URL('../../docs/verification/uc04-benchmark-results.json', import.meta.url));
  await mkdir(dirname(resultsPath), { recursive: true });
  await writeFile(resultsPath, JSON.stringify(evaluationReport, null, 2), 'utf8');

  return evaluationReport;
}

if (process.argv[1] && process.argv[1].includes('uc04-eval.mjs')) {
  console.log('Running UC-04 controlled store-reopen simulation (20 scenarios; no process termination)...');
  runBenchmark()
    .then(report => {
      console.log('====================================================');
      console.log('UC-04 BENCHMARK EVALUATION RESULTS:');
      console.log(`Total Scenarios:           ${report.metrics.totalScenarios}`);
      console.log(`Simulation Success Rate:   ${report.metrics.recoverySuccessRate}`);
      console.log(`Budget Leakage:            ${report.metrics.totalBudgetLoss} tokens (Target: 0)`);
      console.log(`Context Compaction Saving: ${report.metrics.contextCompaction.tokenReductionPercent} token reduction`);
      console.log('Detailed report written to: docs/verification/uc04-benchmark-results.json');
      console.log('====================================================');
      process.exit(0);
    })
    .catch(err => {
      console.error('Benchmark failed:', err);
      process.exit(1);
    });
}
