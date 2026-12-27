import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { pauseFixture } from './task-review-resume.fixture.ts';
import { token } from './project-library.fixture.ts';

const f = await pauseFixture('spec');
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const before = f.state();
  async function open() {
    const page = await browser.newPage();
    page.setDefaultTimeout(240000);
    await page.goto(f.url);
    if (!(await page.isVisible('#conv-token-input'))) await page.click('#conv-operator summary');
    await page.fill('#conv-token-input', token);
    await page.click('#conv-btn-token');
    await page.getByRole('button', { name: 'Add local project' }).click();
    return page;
  }
  const initial = await open();
  await initial.getByRole('button', { name: 'Start isolated repair' }).click();
  await initial.getByText(/Isolated workspace ready/).waitFor();
  await initial.fill('#conv-prompt-input', 'Repair captured line');
  await initial.getByRole('button', { name: 'Run admitted repair' }).click();
  await initial.getByText(/Repair paused/).waitFor();
  await initial.close();
  f.control.paused = false;
  const current = await open();
  const panel = current.locator('#task-verification');
  await panel.getByText('Spec · Saved').waitFor();
  assert.deepEqual(
    f.reviews.map(r => r.role),
    ['spec'],
  );
  await panel.getByRole('button', { name: 'Resume review' }).click();
  await panel.getByText('Standards · Passed').waitFor();
  await panel.getByText('Spec · Passed').waitFor();
  assert.deepEqual(
    f.reviews.map(r => r.role),
    ['spec', 'standards'],
  );
  assert.equal(f.charged(), 14);
  assert.deepEqual(f.state(), before);
  console.log('Reopening Studio left Spec saved. Resume dispatched Standards only and preserved checkout, index and HEAD.');
} finally {
  await browser.close();
  await f.close();
}
