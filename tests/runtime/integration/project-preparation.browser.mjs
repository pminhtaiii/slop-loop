import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checksFixture } from './project-checks.fixture.ts';
import { token } from './project-library.fixture.ts';
const f = await checksFixture();
const browser = await chromium.launch({ channel: 'chrome' });
try {
  mkdirSync(join(f.root, '.github/workflows'), { recursive: true });
  f.picks.push(f.root);
  writeFileSync(join(f.root, '.github/workflows/ci.yml'), 'jobs:\n  job:\n    steps:\n    - name: "text\n      run: pytest\n      continuation"\n      run: |\n        python -m unittest discover');
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  await page.goto(f.url);
  if (!(await page.isVisible('#conv-token-input'))) await page.click('#conv-operator summary');
  await page.fill('#conv-token-input', token);
  await page.click('#conv-btn-token');
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await click('Add local project');
  await click('Discover checks');
  const report = page.locator('#project-checks-report').filter({ hasText: /unvalidated/i });
  await report.waitFor();
  assert.match(await report.innerText(), /unittest.*ci.yml/);
  assert.doesNotMatch(await report.innerText(), /pytest/);
  assert.deepEqual(f.requests, []);
  console.log('Only the literal block command is shown as unvalidated with workflow provenance.');
} finally {
  await browser.close();
  await f.close();
}
