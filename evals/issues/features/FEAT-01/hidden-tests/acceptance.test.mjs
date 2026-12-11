import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const root = resolve(process.env.UC04_WORKSPACE_ROOT || process.cwd());
const { DurableStore } = await import(pathToFileURL(join(root, 'src/persistence/store.ts')).href);
const { StepStateMachine, reconcileAndResume } = await import(pathToFileURL(join(root, 'src/persistence/recovery.ts')).href);
const { UC04_SCHEMA_VERSION } = await import(pathToFileURL(join(root, 'src/persistence/contracts.ts')).href);

test('FEAT-01 hidden acceptance: checkpoint restore preserves completed steps and enforces predecessor readiness', async () => {
  const storeDir = await mkdtemp(join(tmpdir(), 'uc04-feat01-'));
  try {
    const store = new DurableStore(storeDir);
    const machine = new StepStateMachine();
    const baseline = {
      commitHash: '1111111111111111111111111111111111111111',
      branch: 'feat/eval-01',
      isClean: true,
      trackedFilesHash: 'hash-feat-01',
    };
    const task = {
      schemaVersion: UC04_SCHEMA_VERSION,
      taskId: 'feat-01-task',
      runId: 'run-feat-01',
      repositoryId: 'repo-eval',
      workspaceId: 'ws-eval',
      taskType: 'feature',
      goal: 'Crash-safe multi-step checkpoint resume',
      acceptanceCriteria: ['No duplicate completed steps', 'Predecessor readiness enforced'],
      constraints: ['Durable checkpoints'],
      plan: [
        { id: 'step-1', title: 'Step 1', description: 'First', status: 'todo', predecessorIds: [] },
        { id: 'step-2', title: 'Step 2', description: 'Second', status: 'todo', predecessorIds: ['step-1'] },
        { id: 'step-3', title: 'Step 3', description: 'Third', status: 'todo', predecessorIds: ['step-2'] },
      ],
      currentStepIndex: 0,
      changedFiles: [],
      openRisks: [],
      nextAction: 'Start step-1',
      status: 'running',
      stateVersion: 1,
      budgetLedgers: [{ scope: 'task', kind: 'tokens', limit: 10000, consumed: 0, reservations: [], configurationId: 'cfg-1', version: 1 }],
      workspaceBaseline: baseline,
    };

    await store.saveTask(task);
    assert.throws(() => machine.startStep(task, 'step-2'), /predecessor|readiness|not done/iu);

    const s1 = machine.completeStep(machine.startStep(task, 'step-1'), 'step-1', { changedFiles: ['a.ts'], evidenceRefs: ['ev:a'] });
    const s2Doing = machine.startStep(s1, 'step-2');
    await store.saveCheckpoint(s2Doing);

    const freshStore = new DurableStore(storeDir);
    const resumed = await reconcileAndResume('feat-01-task', freshStore, { gitInspector: async () => ({ ...baseline }) });
    assert.equal(resumed.plan[0]?.status, 'done');
    assert.equal(resumed.plan[1]?.status, 'doing');
    assert.equal(resumed.plan[2]?.status, 'todo');
  } finally {
    await rm(storeDir, { recursive: true, force: true });
  }
});
