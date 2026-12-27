import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { recheckFixture } from './task-review-recheck.fixture.ts';
import { token } from './project-library.fixture.ts';

const f = await recheckFixture();
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const before = f.state();
  const page = await browser.newPage();
  page.setDefaultTimeout(240000);
  await page.goto(f.url);
  if (!(await page.isVisible('#conv-token-input'))) await page.click('#conv-operator summary');
  await page.fill('#conv-token-input', token);
  await page.click('#conv-btn-token');
  await page.getByRole('button', { name: 'Add local project' }).click();
  await page.getByRole('button', { name: 'Start isolated repair' }).click();
  await page.getByText(/Isolated workspace ready/).waitFor();
  await page.fill('#conv-prompt-input', 'Repair captured line');
  await page.getByRole('button', { name: 'Run admitted repair' }).click();
  const panel = page.locator('#task-verification');
  await panel.getByRole('button', { name: 'Assign corrections to coder' }).click();
  await panel.getByText('Correction saved. Checks pending.').waitFor();
  assert.equal(f.turns.length, 0);
  const recheck = panel.getByRole('button', { name: 'Check correction and resume reviewers' });
  assert.equal(await recheck.count(), 1);
  await recheck.click();
  await panel.getByRole('button', { name: 'Approve verified commit' }).waitFor();
  assert.match(await panel.innerText(), /Standards · Passed/);
  assert.match(await panel.innerText(), /Spec · Passed/);
  assert.deepEqual(f.corrections, ['corrected\n']);
  assert.deepEqual(
    f.turns.map(t => t.role),
    ['standards', 'spec'],
  );
  assert.equal(f.attempts.length, 1);
  assert.deepEqual(f.state(), before);
  console.log('Both original reviewers resolved the freshly checked correction before Studio showed approval. The developer checkout was unchanged.');
} finally {
  await browser.close();
  await f.close();
}
