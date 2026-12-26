import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { captureFixture } from './project-capture.fixture.ts';
import { token } from './project-library.fixture.ts';

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
const f = await captureFixture();
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 850 } });
  page.setDefaultTimeout(45000);
  await page.goto(f.url);
  if (!(await page.isVisible('#conv-token-input'))) await page.click('#conv-operator summary');
  await page.fill('#conv-token-input', token);
  await page.click('#conv-btn-token');
  await page.getByRole('button', { name: 'Add local project' }).click();
  await page.getByRole('button', { name: 'Prepare repair' }).waitFor();
  const start = page.getByRole('button', { name: 'Start isolated repair' });
  assert.equal(await start.isVisible(), true);
  await page.getByText(/mirror push/).waitFor();
  f.save('main.py', 'staged');
  f.git('add', 'main.py');
  f.save('main.py', 'saved');
  f.save('.env', 'EXCLUDED_CANARY');
  const before = f.state();
  await start.click();
  await page.getByText(/Isolated workspace ready.*0 agent changes/).waitFor();
  assert.deepEqual(f.state(), before);
  f.save('main.py', 'developer edit');
  await page.getByRole('button', { name: 'Refresh workspace' }).click();
  await page.getByText(/Checkout changed.*baseline is unchanged/).waitFor();
  f.save('main.py', "password='EXCLUDED_CANARY'");
  await start.click();
  await page.getByText(/Workspace paused/).waitFor();
  assert.equal(f.git('for-each-ref', 'refs/studio').split('\n').length, 1);
  assert.deepEqual(f.calls, []);
  assert.doesNotMatch(await page.locator('body').innerText(), /EXCLUDED_CANARY|studio-capture-|refs\/studio/);
  console.log('Passed Studio isolation, Git disclosure, checkout divergence and protected input refusal.');
} finally {
  await browser.close();
  await f.close();
}
