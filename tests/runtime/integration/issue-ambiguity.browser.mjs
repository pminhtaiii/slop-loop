import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { ambiguityFixture } from './issue-ambiguity-fixture.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
const f = await ambiguityFixture();
try {
  const p = await browser.newPage({ viewport: { width: 390, height: 844 } });
  p.setDefaultTimeout(6000);
  await p.goto(f.ui.url + '/conversation/issues');
  await p.locator('#token').fill(f.token);
  await p.locator('#issue-url').fill(f.url);
  await p.locator('#import').click();
  await p.getByText('Partial findings', { exact: true }).waitFor();
  await p.getByText('orders.py:1–10').click();
  await p.getByLabel(/What did checkout/).fill('I saw 810 cents but expected 900.');
  await p.screenshot({ path: '.agent-work/ambiguity6.png', fullPage: true, mask: [p.locator('#token')] });
  await p.getByRole('button', { name: 'Submit clarification' }).click();
  await p.getByText('Clarification received', { exact: true }).waitFor();
  assert.equal(f.stats.starts, 1);
  f.comments.push('Please explain how the store calculates the total with SAVE10.');
  await p.locator('#refresh').click();
  await p.getByText('Repository answer', { exact: true }).waitFor();
  assert.equal(await p.locator('#journey input').count(), 0);
  assert.equal(f.stats.starts, 2);
  assert.equal(f.stats.searches, 1);
  assert.equal(f.stats.decisions, 2);
  assert.equal(f.stats.repair, 0);
  console.log('PASS Chrome checkout clarification, cited partial answer and resolution by comment');
} finally {
  await f.close();
  await browser.close();
}
