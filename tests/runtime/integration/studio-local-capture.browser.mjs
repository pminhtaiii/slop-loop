import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { checkout } from './studio-local-capture.fixture.ts';
import { token } from './studio-local-projects.fixture.ts';

const { chromium } = createRequire(import.meta.url)('playwright');
const required = [];
const f = await checkout(() => required);
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage();
  await page.goto(f.ui.url);
  if (!(await page.locator('#conv-token-input').isVisible())) await page.locator('#conv-operator summary').click();
  await page.fill('#conv-token-input', token);
  await Promise.all([page.waitForResponse('**/api/conversations/targets'), page.click('#conv-btn-token')]);
  await page.selectOption('#python-target', { label: 'Payments' });
  const prepare = page.getByRole('button', { name: 'Prepare repair' });
  assert.equal(await prepare.count(), 1);
  await prepare.click();
  await page.getByText('Repair input prepared. No checks have run.', { exact: true }).waitFor();
  assert.equal(f.admitted.length, 1);
  required.push('.env');
  await prepare.click();
  await page.getByText(/Provide a safe substitute/u).waitFor();
  assert.equal(f.admitted.length, 1);
  assert.doesNotMatch(await page.locator('main').innerText(), /MARKER_SECRET|\.env/u);
  console.log('Preparation and safe hold shown without requesting a file list or running checks.');
} finally {
  await browser.close();
  await f.close();
}
