import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { checkpointFixture } from './task-checkpoint.fixture.ts';
import { token } from './project-library.fixture.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
let calls = 0;
const f = await checkpointFixture(async ({ events }) => {
  calls++;
  await events.batch({ 'main.py': 'draft' });
  await events.verified();
});
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 850 } });
  page.setDefaultTimeout(45000);
  await page.goto(f.url);
  if (!(await page.isVisible('#conv-token-input'))) await page.click('#conv-operator summary');
  await page.fill('#conv-token-input', token);
  await page.click('#conv-btn-token');
  await page.getByRole('button', { name: 'Add local project' }).click();
  await page.getByRole('button', { name: 'Start isolated repair' }).click();
  await page.getByText(/Isolated workspace ready/).waitFor();
  const run = page.getByRole('button', { name: 'Run admitted repair' });
  assert.ok(await run.isVisible());
  await run.click();
  await page.getByText(/Progress saved.*4 checkpoints/).waitFor();
  assert.equal(calls, 1);
  assert.doesNotMatch(await page.locator('body').innerText(), /refs\/studio|studio-capture-|draft/);
  console.log('Studio showed durable checkpoint count without a prompt or leaking internal data.');
} finally {
  await browser.close();
  await f.close();
}
