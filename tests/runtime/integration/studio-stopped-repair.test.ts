import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkspaceActivityRegistry } from '../../../src/runtime/workspace-ui-activity.ts';
import { answerView, enablePilotRepairEvidence } from '../../../src/runtime/workspace-ui-repair-evidence.ts';

test('an approved plan without a confirmed patch directs the operator back to the repair host', () => {
  const activity = createWorkspaceActivityRegistry();
  enablePilotRepairEvidence(activity, () => assert.fail('No delivery receipt lookup before a patch'));
  const milestones = [
    { kind: 'investigation_completed', outcome: 'success', summary: 'Baseline reproduced and test protection digest computed' },
    { kind: 'plan_approved', outcome: 'success', summary: 'Fix plan explicitly approved' },
  ];
  const read = (status: string, version: number) => answerView(activity, { id: 'exp', version, status, milestones: [...milestones] });
  assert.equal(read('incomplete', 1)?.['pilotEvidence'], 'Plan approved. No patch confirmed. Check the repair host before retrying.');
  milestones.push({ kind: 'task_failed', outcome: 'failure', summary: 'Private provider error' });
  assert.equal(read('failed', 2)?.['pilotEvidence'], 'Plan approved. No patch confirmed. Check the repair host before retrying.');
});
