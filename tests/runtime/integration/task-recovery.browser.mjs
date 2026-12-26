import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { recoveryFixture } from './task-recovery.fixture.ts';
import { token } from './project-library.fixture.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
const f = await recoveryFixture();
try {
  const open = async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 850 } });
    page.setDefaultTimeout(45000);
    await page.goto(f.url);
    if (!(await page.isVisible('#conv-token-input'))) await page.click('#conv-operator summary');
    await page.fill('#conv-token-input', token);
    await page.click('#conv-btn-token');
    await page.getByRole('button', { name: 'Add local project' }).click();
    await page.getByRole('button', { name: 'Start isolated repair' }).waitFor();
    return page;
  };
  const first = await open();
  await first.getByRole('button', { name: 'Start isolated repair' }).click();
  await first.getByText(/Isolated workspace ready/).waitFor();
  await first.getByRole('button', { name: 'Run admitted repair' }).click();
  await first.getByText(/Repair paused/).waitFor();
  await first.close();
  await f.restart();
  const page = await open();
  assert.equal(await page.locator('#local-task-recovery').count(), 1);
  await page.getByText(/Recovered.*verify/).waitFor();
  assert.deepEqual(f.calls, ['admit', 'initial']);
  await page.getByRole('button', { name: 'Resume saved repair' }).click();
  await page.getByText(/Progress saved.*4 checkpoints/).waitFor();
  assert.deepEqual(f.calls, ['admit', 'initial', 'resume', 'continued-draft']);
  assert.doesNotMatch(await page.locator('body').innerText(), /refs\/studio|studio-capture-|draft/);
  console.log('Reopened Studio on saved step, explicit Resume advanced once with no replay or private data.');
} finally {
  await browser.close();
  await f.close();
}
