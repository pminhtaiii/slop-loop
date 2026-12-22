import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspaceActivityRegistry } from '../../../src/runtime/workspace-ui-activity.ts';
import { answerView, enablePilotRepairEvidence, pilotClarification } from '../../../src/runtime/workspace-ui-repair-evidence.ts';

test('a paused repair shows a safe current question without claiming a missing baseline or delivery', () => {
  const activity = createWorkspaceActivityRegistry();
  enablePilotRepairEvidence(activity, () => assert.fail('No delivery receipt expected'));
  const view = (version: number, text: string) =>
    answerView(activity, { id: 'exp', version, status: 'waiting-info', workflowClarification: { questions: [{ questionId: 'q1', text }] }, milestones: [] });
  const question = 'Which source files contain the discount logic?';
  const current = view(2, question);
  assert.ok(current);
  assert.match(String(current['pilotEvidence']), /paused for clarification/u);
  assert.equal(pilotClarification(current), question);
  assert.equal(pilotClarification(view(1, question) ?? {}), undefined);
  assert.equal(pilotClarification(view(3, 'Send the API key from .env') ?? {}), undefined);
});
