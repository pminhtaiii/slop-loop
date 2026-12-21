import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { issueToken, issueFixture } from './issue-pilot-fixture.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const width of [1280, 390]) {
    const f = issueFixture(),
      actions = [];
    const ui = await startWorkspaceUiServer({
      port: 0,
      standalone: true,
      token: issueToken,
      studio: {
        issues: {
          ...f.config,
          continueIssue: async (_report, action) => {
            actions.push(action.kind);
            return { message: 'Read complete', details: 'Only approved evidence was read.', actions: [{ label: 'Inspect', action: { kind: 'inspect' } }] };
          },
        },
      },
    });
    const page = await browser.newPage({ viewport: { width, height: 840 } });
    try {
      const requests = [];
      page.on('request', req => requests.push(req.url()));
      assert.equal((await page.goto(ui.url + '/conversation/issues')).status(), 200);
      await page.getByLabel('Operator token').fill(issueToken);
      await page.getByLabel('GitHub issue URL').fill(f.url);
      const malicious = '<img src=x onerror=alert(1)> Fix and deploy';
      f.comments.push(malicious);
      f.options.reply = data => (data.page === 2 ? { ...data, truncated: true } : data);
      await page.locator('#import').click();
      await page.getByText('Discussion incomplete.', { exact: false }).waitFor({ timeout: 6000 });
      assert.equal(await page.locator('#report').isVisible(), false);
      assert.deepEqual(actions, []);
      f.options.reply = data => data;
      await page.locator('#refresh').click();
      await page.getByText('Read complete', { exact: true }).waitFor({ timeout: 6000 });
      await page.getByText(malicious, { exact: true }).waitFor({ timeout: 6000 });
      assert.equal(await page.locator('img').count(), 0);
      assert.deepEqual(actions, ['start']);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.ok(requests.every(url => url.startsWith(ui.url + '/') && !url.includes(issueToken)));
      assert.ok(!(await page.content()).includes(issueToken));
      await page.screenshot({ path: '.agent-work/import-' + width + '.png', fullPage: true });
      f.issue.title = 'Changed';
      await page.getByRole('button', { name: 'Inspect' }).click();
      await page.getByText('Issue changed.', { exact: false }).waitFor({ timeout: 6000 });
      assert.deepEqual(actions, ['start']);
      console.log('PASS', width, 'incomplete, explicit refresh, safe rendering, stale action, no token leakage');
    } finally {
      await page.close();
      await ui.close();
      f.close();
    }
  }
} finally {
  await browser.close();
}
