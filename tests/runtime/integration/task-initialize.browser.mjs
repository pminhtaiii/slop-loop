import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { initialization } from './task-initialize.fixture.ts';
import { token } from './project-library.fixture.ts';

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
const f = await initialization();
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 850 } });
  page.setDefaultTimeout(45000);
  await page.goto(f.url);
  if (!(await page.isVisible('#conv-token-input'))) await page.click('#conv-operator summary');
  await page.fill('#conv-token-input', token);
  await page.click('#conv-btn-token');
  f.save('main.py', 'existing');
  await page.getByRole('button', { name: 'Add local project' }).click();
  const start = page.getByRole('button', { name: 'Start isolated repair' });
  await start.waitFor();
  await page.getByRole('button', { name: 'Prepare repair' }).click();
  await page.getByText(/Private input prepared/).waitFor();
  assert.equal(existsSync(join(f.root, '.git')), false);
  await start.click();
  await page.getByText(/Isolated workspace ready.*0 agent changes/).waitFor();
  assert.equal(f.git('for-each-ref', 'refs/heads'), '');
  assert.equal(f.git('ls-files', '--stage'), '');
  assert.equal(readFileSync(join(f.root, 'main.py'), 'utf8'), 'existing');
  await page.getByRole('button', { name: 'Refresh workspace' }).click();
  await page.getByText(/Isolated workspace ready.*0 agent changes/).waitFor();
  assert.deepEqual(f.calls, []);
  console.log('Studio prepared existing code read-only, initialized at repair, and refreshed with an unborn branch.');
} finally {
  await browser.close();
  await f.close();
}
