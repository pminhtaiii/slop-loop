import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { REPAIR_ACTIONS } from '../../../src/runtime/workspace-ui-repair-actions.ts';

const group = { questionId: 'q', questionDigest: 'digest', questions: [{ text: 'One?' }, { text: 'Two?' }] };
const record = { questionId: 'q', questionDigest: 'digest', answers: ['A', 'B'] };
const experiment = { id: 'exp', version: 2, status: 'waiting-info', workflowClarification: group, answers: [record], control: { taskVersion: 4, controlVersion: 3 } };
const owner = { control: { mode: 'runnable', version: 3 } };
const decisions = runInNewContext(REPAIR_ACTIONS + '\n({clarificationAnswered,reloadState})', {
  hasT: (value: unknown) => typeof value === 'string' && !!value.trim(),
  errOf: () => 'unavailable',
}) as { clarificationAnswered(exp: unknown): boolean; reloadState(ctx: unknown, id: string): Promise<void> };

test('only complete matching recorded answers permit continuation', () => {
  assert.ok(decisions.clarificationAnswered(experiment));
  for (const change of [{ answers: ['A'] }, { answers: ['A', ' '] }, { questionId: 'other' }, { questionDigest: 'old' }]) {
    assert.ok(!decisions.clarificationAnswered({ ...experiment, answers: [{ ...record, ...change }] }));
  }
});

test('an incompatible owner read cannot offer a direction', async () => {
  for (const [control, available] of [
    [{ taskVersion: 4, controlVersion: 3 }, true],
    [{ taskVersion: 0, controlVersion: 3 }, false],
    [{ taskVersion: 4, controlVersion: 2 }, false],
  ] as const) {
    const repair = { generation: 0, approval: null };
    const ctx = {
      state: { workflow: 'repair', repair },
      renderAll: () => undefined,
      setStatus: () => undefined,
      apiCall: (route: string) => (route === 'repairStateRefresh' ? { ...experiment, control } : owner),
    };
    await decisions.reloadState(ctx, 'exp');
    assert.equal(Boolean(repair.approval), available);
  }
});
