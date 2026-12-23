import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { livePause } from './live-pause-fixture.ts';
{
  const width = 1280;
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
    const reply = f.options.reply;
    f.options.reply = () => {
      throw Error('unavailable');
    };
    await button('Open session').click();
    await button('Retry opening session').waitFor();
    assert.deepEqual(f.effects, ['classify', 'assess']);
    f.options.reply = reply;
    f.comments.push('changed');
    await button('Retry opening session').click();
    await page
      .locator('#thread')
      .getByText(/Issue changed/)
      .waitFor();
    assert.equal(await button('Retry opening session').count(), 0);
    f.comments.pop();
    f.options.reply = () => {
      throw Error('unavailable');
    };
    await recover();
    await button('Open session').click();
    await button('Retry opening session').waitFor();
    f.options.reply = reply;
    await button('Retry opening session').click();
    await page
      .locator('#thread')
      .getByText(/Assessment complete/)
      .waitFor();
    assert.deepEqual(f.effects, ['classify', 'assess']);
  } finally {
    f.release();
    await browser?.close();
    await f.close();
  }
}
