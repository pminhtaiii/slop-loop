import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { livePause } from './live-pause-fixture.ts';
const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const width of [1280, 390]) {
    const f = await livePause();
    const page = await browser.newPage({ locale: 'en-US', viewport: { width, height: 820 } });
    page.setDefaultTimeout(6000);
    try {
      await page.goto(f.ui.url + '/conversation/thread');
      await page.fill('#token', f.token);
      await page.press('#token', 'Enter');
      await page.fill('#prompt', f.url);
      await page.press('#prompt', 'Enter');
      await f.started;
      if (width < 720) await page.click('#menu');
      await page.click('#recover');
      const live = page.locator('#live-repairs');
      await live.getByRole('button', { name: 'Pause repair' }).click();
      await live.getByText(/Pause requested/).waitFor();
      const resume = live.getByRole('button', { name: 'Resume repair' });
      assert.equal(await resume.count(), 0);
      f.release();
      await resume.waitFor();
      assert.deepEqual(f.effects, ['classify', 'assess']);
      await resume.click();
      await page.click('#recovery-close');
      await page.getByRole('button', { name: 'Approve and continue' }).waitFor();
      assert.deepEqual(f.effects, ['classify', 'assess', 'admit', 'start']);
      console.log('Manual pause and resume passed', width);
    } finally {
      f.release();
      await page.close();
      await f.close();
    }
  }
} finally {
  await browser.close();
}
