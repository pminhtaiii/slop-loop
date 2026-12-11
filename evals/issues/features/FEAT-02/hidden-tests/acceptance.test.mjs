import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const root = resolve(process.env.UC04_WORKSPACE_ROOT || process.cwd());
const { DurableStore } = await import(pathToFileURL(join(root, 'src/persistence/store.ts')).href);
const { pauseTask, resumeTask } = await import(pathToFileURL(join(root, 'src/persistence/task-control.ts')).href);
const { reconcileAndResume } = await import(pathToFileURL(join(root, 'src/persistence/recovery.ts')).href);
const { BudgetTracker } = await import(pathToFileURL(join(root, 'src/persistence/accounting.ts')).href);
const { UC04_SCHEMA_VERSION } = await import(pathToFileURL(join(root, 'src/persistence/contracts.ts')).href);

test('FEAT-02 hidden acceptance: deliberate pause blocks auto-resume and budget limits persist across reload', async () => {
  const storeDir = await mkdtemp(join(tmpdir(), 'uc04-feat02-'));
  try {
    const store = new DurableStore(storeDir);
    const baseline = {
      commitHash: '2222222222222222222222222222222222222222',
      branch: 'feat/eval-02',
      isClean: true,
      trackedFilesHash: 'hash-feat-02',
    };
    const task = {
      schemaVersion: UC04_SCHEMA_VERSION,
      taskId: 'feat-02-task',
      runId: 'run-feat-02',
      repositoryId: 'repo-eval',
      workspaceId: 'ws-eval',
      taskType: 'feature',
      goal: 'Pause and cumulative budget retention',
      acceptanceCriteria: ['Pause holds until explicit resume', 'Budget survives reload'],
      constraints: ['No budget reset'],
      plan: [{ id: 'step-1', title: 'Step 1', description: 'Work', status: 'todo', predecessorIds: [] }],
      currentStepIndex: 0,
      changedFiles: [],
      openRisks: [],
      nextAction: 'Start step-1',
      status: 'paused',
      stateVersion: 1,
      budgetLedgers: [{ scope: 'task', kind: 'tokens', limit: 1000, consumed: 700, reservations: [], configurationId: 'cfg-2', version: 1 }],
      workspaceBaseline: baseline,
    };

    await store.saveTask(task);
    await store.saveCheckpoint(task);
    await pauseTask(store, { taskId: 'feat-02-task', expectedRevision: 1, pauseKey: 'pause-feat02', operatorRef: 'op-eval' });

    const freshStore = new DurableStore(storeDir);
    const held = await reconcileAndResume('feat-02-task', freshStore, { gitInspector: async () => ({ ...baseline }) });
    assert.equal(held.status, 'paused');

    const pauseRec = await freshStore.loadPauseRecord('feat-02-task');
    assert.equal(pauseRec?.active, true);
    await resumeTask(freshStore, { taskId: 'feat-02-task', expectedRevision: pauseRec.revision, resumeKey: 'resume-feat02', operatorRef: 'op-eval' });
    await freshStore.saveTask({ ...held, status: 'running', stateVersion: held.stateVersion + 1 });

    const resumed = await reconcileAndResume('feat-02-task', freshStore, { gitInspector: async () => ({ ...baseline }) });
    assert.equal(resumed.status, 'running');

    const tracker = new BudgetTracker(resumed.budgetLedgers);
    assert.throws(() => tracker.reserve('req-over', [{ scope: 'task', kind: 'tokens', amount: 400 }]));
    tracker.reserve('req-fit', [{ scope: 'task', kind: 'tokens', amount: 300 }]);
    tracker.settle('req-fit', { amount: 300 });
    assert.equal(tracker.getConsumed('task', 'tokens'), 1000);
  } finally {
    await rm(storeDir, { recursive: true, force: true });
  }
});
