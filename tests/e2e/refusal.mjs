import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { answerFixture } from '../runtime/integration/issue-answer-fixture.ts';

/** Exercise an isolated denial against the real issue form. */
export async function refusal(setup, message, decisions, starts) {
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const f = await answerFixture();
    try {
      const page = await browser.newPage();
      page.setDefaultTimeout(12000);
      await page.goto(f.ui.url + '/conversation/issues');
      const token = page.getByLabel('Operator token');
      const open = page.getByRole('button', { name: 'Open issue' });
      await page.getByLabel('GitHub issue URL').fill(f.url);
      setup(f);
      await token.fill(f.token);
      await open.click();
      await page.getByText(message, { exact: true }).waitFor();
      assert.equal(await page.getByText(/Checkout applies SAVE10 twice|orders.py:/).count(), 0);
      assert.equal(f.stats.starts, starts);
      assert.equal(f.stats.decisions, decisions);
      assert.equal(f.stats.repair, 0);
      console.log('PASS safe refusal');
    } finally {
      await f.close();
    }
  } finally {
    await browser.close();
  }
}
