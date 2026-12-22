import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { livePause } from './live-pause-fixture.ts';
for (const width of [1280, 390]) {
  const f = await livePause(90000);
  let browser, page;
  const launch = async () => {
    browser = await chromium.launch({ channel: 'chrome' });
    page = await browser.newPage({ locale: 'en-US', viewport: { width, height: 830 } });
    page.setDefaultTimeout(15000);
    await page.goto(f.ui.url + '/conversation/thread');
    await page.fill('#token', f.token);
    await page.press('#token', 'Enter');
  };
  const recover = async () => {
    if (width < 720) await page.click('#menu');
    await page.click('#recover');
  };
  const button = name => page.getByRole('button', { name, exact: true });
  try {
    await launch();
    await page.fill('#prompt', f.url);
    await page.press('#prompt', 'Enter');
    await f.started;
    await recover();
    await button('Pause repair').click();
    await page.getByText(/Pause requested/).waitFor();
    f.release();
    await button('Resume repair').waitFor();
    await browser.close();
    await launch();
    await recover();
    if (width === 1280) {
      await button('Open session').click();
      await page
        .locator('#thread')
        .getByText(/Assessment complete/)
        .waitFor();
      assert.deepEqual(f.effects, ['classify', 'assess']);
      await recover();
    }
    await button('Resume repair').click();
    if (width === 390) {
      await page
        .locator('#live-repairs')
        .getByText(/Awaiting approval/)
        .waitFor();
      await button('Open session').click();
    } else await page.click('#recovery-close');
    await button('Approve and continue').waitFor();
    assert.ok((await page.innerText('#thread')).includes(f.url));
    assert.deepEqual(f.effects, ['classify', 'assess', 'admit', 'start']);
    await button('Approve and continue').click();
    await page.getByText(/Delivered locally/).waitFor();
    assert.deepEqual(f.effects, ['classify', 'assess', 'admit', 'start', 'decision', 'resume']);
    console.log('Fresh Chrome recovery passed', width);
  } finally {
    f.release();
    await browser?.close();
    await f.close();
  }
}
