import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { REPAIR_OUTCOME } from '../../../src/runtime/workspace-ui-repair-outcome.ts';

import { REPAIR_ACTIONS } from '../../../src/runtime/workspace-ui-repair-actions.ts';

test('a rejected owner refresh keeps confirmed facts and blocks another start until reconciliation', async () => {
  const experiment = { id: 'exp1', version: 2, status: 'completed' };
  const repair = { generation: 0, experiment, experimentId: experiment.id, readUncertain: false, maxExpVer: 2 };
  const state = { workflow: 'repair', streamBroken: false, repair };
  let result = { ...experiment, id: 'foreign' };
  const ctx = { state, apiCall: async () => result, setStatus: () => undefined, renderAll: () => undefined };
  const read = async () => {
    await (runInNewContext(REPAIR_ACTIONS + '\nreloadState(ctx,"exp1")', {
      ctx,
      errOf: String,
      stageState: () => ({ f: [] }),
      tasklessIntake: () => false,
    }) as Promise<void>);
  };
  await read();
  assert.equal(repair.experiment, experiment);
  assert.equal(state.streamBroken, true);
  assert.equal(repair.readUncertain, true);
  result = experiment;
  await read();
  assert.equal(state.streamBroken, false);
  assert.equal(repair.readUncertain, false);
});

test('successful investigation does not imply a passing baseline', () => {
  const label = (summary: string): unknown =>
    runInNewContext(REPAIR_OUTCOME + '\nbaselineLabel(ms)', {
      ms: [{ kind: 'investigation_completed', outcome: 'success', summary }],
    });
  assert.equal(label('Investigation complete'), 'Chưa có bằng chứng kiểm thử ban đầu');
  assert.equal(label('Baseline reproduced and test protection digest computed'), 'Kiểm thử ban đầu thất bại · Baseline reproduced and test protection digest computed');
  assert.equal(label('No failing check observed'), 'Kiểm thử ban đầu đã đạt');
});
