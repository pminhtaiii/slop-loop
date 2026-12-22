import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { answerFixture } from '../runtime/integration/issue-answer-fixture.ts';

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
    const reads = f.calls.length;
    await open.click();
    assert.ok(await token.evaluate(input => input.validity.valueMissing));
    await token.fill('wrong-operator');
    const refused = page.waitForResponse(response => response.url().endsWith('/api/conversations/issues'));
    await open.click();
    assert.equal((await refused).status(), 401);
    assert.equal(f.calls.length, reads);
    assert.equal(f.stats.decisions, 0);
    await token.fill(f.token);
    await open.click();
    await page.getByRole('heading', { name: 'Repository answer' }).waitFor();
    await token.fill('another-operator');
    assert.equal(await page.getByText('Checkout applies SAVE10 twice', { exact: false }).count(), 0);
    assert.equal(await page.getByText(f.issue.title).isVisible(), false);
    assert.equal(f.stats.starts, 1);
    assert.equal(f.stats.repair, 0);
    console.log('PASS unauthorized and switched operator');
  } finally {
    await f.close();
  }
} finally {
  await browser.close();
}
