import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { repairFixture } from './issue-repair-fixture.ts';
import { issueToken } from './issue-pilot-fixture.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const width of [1280, 390]) {
    const f = await repairFixture(),
      page = await browser.newPage({ viewport: { width, height: 850 } });
    try {
      f.options.replace = width === 390;
      await page.goto(f.ui.url + '/conversation/issues');
      await page.locator('#token').fill(issueToken);
      await page.locator('#issue-url').fill(f.url);
      const click = name => page.getByRole('button', { name, exact: true }).click();
      const see = text => page.locator('#journey').getByText(text).first().waitFor();
      await click('Open issue');
      await see('Opt in');
      assert.equal(f.calls.length, 0);
      await click('Start isolated repair');
      await see('810 instead of 900');
      await click('Approve');
      await see('Resume explicitly');
      assert.deepEqual(f.calls, ['start', 'decision']);
      await click('Resume');
      await see('Run SAVE10 and pytest');
      await see('price(items, code)');
      await page.screenshot({ path: '.agent-work/repair-' + width + '.png', fullPage: true, mask: [page.locator('#token')] });
      await click('Approve');
      await see('Resume explicitly');
      await click('Resume');
      await see(f.options.replace ? 'Patch applied' : 'Review accepted');
      assert.equal((await page.locator('#journey').innerText()).includes('Completed'), !f.options.replace);
      assert.deepEqual(f.calls, ['start', 'decision', 'resume', 'decision', 'resume']);
      console.log('PASS', width, 'isolated repair, explicit approval and resume, replacement:', f.options.replace);
    } finally {
      await page.close();
      await f.close();
    }
  }
} finally {
  await browser.close();
}
