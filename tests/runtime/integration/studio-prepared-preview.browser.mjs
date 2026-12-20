import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { realpathSync } from 'node:fs';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { observeCommentary, observeSpecialist } from '../../../src/runtime/repair-commentary.ts';
import { withRepairProgress, finishRepairProgress } from '../../../src/runtime/repair-progress.ts';
import { eligibleTurn } from '../../../src/foundation/specialist-preview.ts';
import { createFixtureProviderRequest } from '../support/uc03/port-fixtures.ts';
import { repairUsesVietnamese, spans, text, token } from './studio-intake-fixture.ts';

const { chromium } = createRequire(import.meta.url)('playwright');
const release = Promise.withResolvers();
const frames = ['I will', 'I will inspect'].map(prefix => ({ prefix, ...Promise.withResolvers() }));
const owner = createServer(async (req, res) => {
  const reply = result => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, result }));
  if (req.url === '/api/catalog') return reply({ profileId: 'python', repositoryIds: ['calc'], checkSetIds: ['unit'] });
  if (req.method !== 'POST' || req.url !== '/api/experiments') return res.writeHead(404).end();
  const id = 'repair1';
  await withRepairProgress(req, res, async admit => {
    admit(id);
    await observeCommentary(
      'run1',
      () => {},
      async tracker => {
        tracker.assign('investigator', 'assignment_start');
        const request = createFixtureProviderRequest({ modelId: 'gemini-3.5-flash-lite', role: 'coder', purpose: 'propose-plan', runId: 'run1' });
        await observeSpecialist(request, async () => {
          const turn = eligibleTurn(request, true, false);
          assert.ok(turn);
          for (const frame of frames) {
            await frame.promise;
            turn.publish(frame.prefix);
          }
          await release.promise;
        });
      },
    );
  });
  finishRepairProgress(res, 200, { ok: true, result: { id, version: 1, status: 'incomplete', milestones: [] } });
});
await new Promise(resolve => owner.listen(0, '127.0.0.1', resolve));
const target = {
  name: 'Calculator',
  root: realpathSync('.'),
  language: 'python',
  revision: 'one',
  repair: { profileId: 'python', repositoryId: 'calc', checkSetId: 'unit', reproduction: 'python -m pytest' },
};
const ui = await startWorkspaceUiServer({
  port: 0,
  standalone: true,
  token,
  targetUrl: 'http://127.0.0.1:' + owner.address().port,
  studio: {
    targets: { current: () => [target], fetchForRoot: () => fetch },
    intake: {
      allowed: true,
      permitsText: () => true,
      maxCalls: 2,
      maxTokens: 20000,
      maxConcurrent: 1,
      timeoutMs: 5000,
      complete: async body => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(spans(JSON.parse(body).messages[1].content)) } }] }),
    },
  },
});
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  await page.goto(ui.url + '/conversation/repair');
  if (!(await page.locator('#conv-token-input').isVisible())) await page.locator('#conv-operator summary').click();
  await page.fill('#conv-token-input', token);
  await page.press('#conv-btn-token', 'Enter');
  await page.selectOption('#python-target', { label: 'Calculator' });
  const repairLocalized = repairUsesVietnamese(await page.locator('#conv-prompt-input').getAttribute('aria-label'));
  const intakeHelp = repairLocalized
    ? 'Mô tả mục tiêu, kết quả thực tế và kết quả mong đợi. Groq có thể trích thông tin và bắt đầu lượt sửa ngay.'
    : 'Describe the goal, actual result and expected result. Send uses Groq for extraction and may start a repair immediately.';
  await page.getByText(intakeHelp, { exact: true }).waitFor();
  await page.fill('#conv-prompt-input', text);
  await page.press('#conv-submit-btn', 'Enter');
  const admitted = page.getByText('Experiment admitted', { exact: true });
  await admitted.waitFor({ state: 'attached' });
  assert.equal(await admitted.isVisible(), false);

  const draft = page.locator('[data-provisional]');
  for (const { prefix, resolve } of frames) {
    resolve();
    await draft.getByText(prefix, { exact: true }).waitFor();
  }
  release.resolve();
  await draft.waitFor({ state: 'detached' });
  console.log('Prepared Calculator showed both investigator prefixes and cleared the draft');
} finally {
  for (const frame of frames) frame.resolve();
  release.resolve();
  await browser.close();
  await ui.close();
  owner.close();
}
