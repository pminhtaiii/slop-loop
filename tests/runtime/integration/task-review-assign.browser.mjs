import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { assignmentFixture } from './task-review-assign.fixture.ts';
import { token } from './project-library.fixture.ts';

const f = await assignmentFixture(1);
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
  await panel.getByText('Spec · Blocked').waitFor();
  assert.match(await panel.innerText(), /2 corrections · 1 advisory · 0 of 1 rounds used/);
  assert.equal(f.attempts.length, 0);
  await panel.getByRole('button', { name: 'Assign corrections to coder' }).click();
  await panel.getByText('Correction saved. Checks pending.').waitFor();
  assert.match(await panel.innerText(), /1 of 1 rounds used/);
  assert.equal(await panel.getByRole('button').count(), 0);
  assert.equal(f.attempts.length, 1);
  assert.equal(f.reviews.length, 2);
  assert.equal(f.git('show', 'refs/studio/' + f.attempts[0] + '/checkpoint:main.py'), 'corrected');
  assert.deepEqual(f.state(), before);
  console.log('Studio grouped both reports into one assignment, saved the correction, and awaited checks without further dispatch.');
} finally {
  await browser.close();
  await f.close();
}
