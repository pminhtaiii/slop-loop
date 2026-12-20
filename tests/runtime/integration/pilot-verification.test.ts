import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03/identity.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { createWorkspaceActivityRegistry } from '../../../src/runtime/workspace-ui-activity.ts';
import { enablePilotRepairEvidence } from '../../../src/runtime/workspace-ui-repair-evidence.ts';

test('pilot shows last proven milestone without starting another repair', async t => {
  const token = 'pilot-verification-operator';
  const activityRegistry = createWorkspaceActivityRegistry();
  const state = {
    id: 'exp',
    version: 1,
    status: 'completed',
    taskId: 'task',
    runId: 'run',
    submission: { repositoryId: 'shop', checkSetId: 'pytest' },
    milestones: [] as { kind: string; outcome: string; summary: string }[],
  };
  const proof = { experimentDigest: '', requiredApprovals: 'approved', targeted: 'pass', requiredRegressions: 'pass', review: 'accepted' } as const;
  let overrides: Record<string, string> = {};
  enablePilotRepairEvidence(activityRegistry, () => ({ ...proof, experimentDigest: computeCanonicalSha256(state), ...overrides }));
  const methods: string[] = [];
  const host = createServer((req, res) => {
    methods.push(req.method ?? '');
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, result: state }));
  });
  await new Promise<void>(resolve => host.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    host.close();
  });
  const addr = host.address();
  assert.ok(addr && typeof addr !== 'string');
  const ui = await startWorkspaceUiServer({ port: 0, token, targetUrl: 'http://127.0.0.1:' + addr.port, activityRegistry });
  t.after(() => ui.close());
  const check = async (message: RegExp, status = 'incomplete') => {
    state.version++;
    const response = await fetch(ui.url + '/api/conversations/repairs/exp', { headers: { 'x-operator-token': token, origin: ui.url } });
    assert.equal(response.status, 200);
    const { result } = (await response.json()) as { result: { status: string; pilotEvidence: string } };
    assert.equal(result.status, status);
    assert.match(result.pilotEvidence, message);
  };
  const add = (kind: string, summary: string, outcome = 'success') => state.milestones.push({ kind, summary, outcome });
  await check(/No baseline/);
  add('investigation_completed', 'No failing check observed');
  await check(/not reproduced/);
  add('investigation_completed', 'Baseline reproduced and test protection digest computed');
  state.status = 'waiting-approval';
  await check(/Approval pending/, 'waiting-approval');
  state.status = 'completed';
  add('plan_approved', 'Fix plan explicitly approved');
  add('patch_applied', 'Patch applied');
  await check(/Patch applied. Verify/);
  add('verification_completed', 'Required verification did not pass', 'failure');
  await check(/Checks failed/);
  add('patch_applied', 'Patch applied');
  add('verification_completed', 'All verification checks passed');
  await check(/Review missing/);
  add('review_completed', 'Reviewer accepted patch');
  await check(/terminal/i);
  add('task_completed', 'Task completed with current evidence');
  await check(/Delivery confirmed/, 'completed');
  for (const key of ['targeted', 'requiredRegressions', 'requiredApprovals', 'review', 'experimentDigest']) {
    overrides = { [key]: 'failed' };
    await check(/Receipt/);
  }
  overrides = {};
  state.version -= 3;
  await check(/stale/);
  assert.ok(methods.every(method => method === 'GET'));
});
