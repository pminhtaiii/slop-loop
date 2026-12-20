import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { createWorkspaceActivityRegistry } from '../../../src/runtime/workspace-ui-activity.ts';
import { enablePilotRepairEvidence } from '../../../src/runtime/workspace-ui-repair-evidence.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03/identity.ts';

const { chromium } = createRequire(import.meta.url)('playwright');
const activityRegistry = createWorkspaceActivityRegistry();
const token = 'pilot-verification-browser';
const milestone = (kind, summary, outcome = 'success') => ({ kind, outcome, summary });
const patch = milestone('patch_applied', 'Patched');
const state = {
  id: 'exp',
  taskId: 'task',
  runId: 'run',
  version: 1,
  status: 'completed',
  submission: { repositoryId: 'shop', checkSetId: 'pytest' },
  diff: { patch: '+first' },
  milestones: [
    milestone('investigation_completed', 'Baseline reproduced and test protection digest computed'),
    milestone('plan_approved', 'Fix plan explicitly approved'),
    patch,
    milestone('verification_completed', 'All verification checks passed'),
    milestone('review_completed', 'Reviewer accepted patch'),
    milestone('task_completed', 'Task completed with current evidence'),
  ],
};
const receipt = { experimentDigest: computeCanonicalSha256(state), requiredApprovals: 'approved', targeted: 'pass', requiredRegressions: 'pass', review: 'accepted' };
enablePilotRepairEvidence(activityRegistry, () => receipt);
const writes = [];
const host = createServer((req, res) => {
  if (req.method !== 'GET') writes.push(req.url);
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, result: req.url === '/api/catalog' ? { repositoryIds: ['shop'], checkSetIds: ['pytest'] } : state }));
});
await new Promise(resolve => host.listen(0, '127.0.0.1', resolve));
const ui = await startWorkspaceUiServer({ port: 0, targetUrl: 'http://127.0.0.1:' + host.address().port, token, activityRegistry });
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  const reopen = async expected => {
    await page.goto(ui.url + '/conversation/repair?experimentId=exp');
    if (!(await page.locator('#conv-token-input').isVisible())) await page.locator('#conv-operator summary').click();
    await page.fill('#conv-token-input', token);
    await page.click('#conv-btn-token');
    const card = page.locator('.repair-result');
    await card.getByText(expected, { exact: false }).waitFor();
    assert.equal(/Result: Completed|Kết quả: Đã hoàn tất/.test(await card.innerText()), expected === 'Delivery confirmed');
  };
  await reopen('Delivery confirmed');
  state.version++;
  state.diff.patch = '+second';
  state.milestones.push(patch);
  await reopen('Patch applied. Verify');
  state.version++;
  state.milestones.push(...state.milestones.slice(3, 6));
  await reopen('Receipt missing or stale');
  assert.deepEqual(writes, []);
  console.log('PASS: reopened owner result, replaced patch and stale receipt, no writes');
} finally {
  await browser.close();
  await ui.close();
  host.close();
}
