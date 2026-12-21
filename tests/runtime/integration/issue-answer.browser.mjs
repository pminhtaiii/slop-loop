import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { answerFixture } from './issue-answer-fixture.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const f = await answerFixture();
  try {
    const p = await browser.newPage({ viewport: { width: 390, height: 844 } });
    p.setDefaultTimeout(10000);
    await p.goto(f.ui.url + '/conversation/issues');
    await p.locator('#token').fill(f.token);
    await p.locator('#issue-url').fill(f.url);
    f.options.lost = true;
    await p.locator('#import').click();
    await p.getByText('Repository answer', { exact: true }).waitFor();
    await p.getByText('orders.py:1–10').click();
    await p.getByText(/total = apply_discount/).waitFor();
    await p.screenshot({ path: '.agent-work/answer5.png', fullPage: true, mask: [p.locator('#token')] });
    await p.locator('#refresh').click();
    await p.getByText('Repository answer', { exact: true }).waitFor();
    assert.equal(await p.locator('#journey h2').count(), 1);
    assert.equal(f.stats.starts, 1);
    assert.equal(f.stats.reads, 2);
    const started = Promise.withResolvers();
    f.comments.push('More context on checkout.');
    f.options.deciding = async () => {
      started.resolve();
      return new Promise(() => undefined);
    };
    await p.locator('#refresh').click();
    await started.promise;
    await p.locator('#cancel').click();
    await p.getByText('Cancelled.', { exact: true }).waitFor();
    assert.equal(f.stats.starts, 1);
    await p.locator('#token').fill('other');
    await p.locator('#import').click();
    await p.locator('#status.blocked').waitFor();
    assert.equal(await p.locator('#journey').isVisible(), false);
    console.log('PASS Chrome pricing, citations, lost receipt, replay and foreign operator');
  } finally {
    await f.close();
  }
} finally {
  await browser.close();
}
