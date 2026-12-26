import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { checksFixture } from './project-checks.fixture.ts';
import { token } from './project-library.fixture.ts';

const f = await checksFixture();
const browser = await chromium.launch({ channel: 'chrome' });
try {
  mkdirSync(join(f.root, '.github/workflows'), { recursive: true });
  writeFileSync(
    join(f.root, '.github/workflows/ci.yml'),
    `jobs:
  test:
    steps:
      - name: !!str &desc 'checks
        run: pytest
        end'
        run: echo ok`,
  );
  writeFileSync(join(f.root, 'README.md'), 'python -m unittest discover');
  f.picks.push(f.root);
  const page = await browser.newPage();
  await page.goto(f.url);
  if (!(await page.isVisible('#conv-token-input'))) await page.click('#conv-operator summary');
  await page.fill('#conv-token-input', token);
  await page.click('#conv-btn-token');
  await page.getByRole('button', { name: 'Add local project' }).click();
  await page.getByRole('button', { name: 'Discover checks' }).click();
  const report = page.locator('#project-checks-report').filter({ hasText: /unittest.*README.md/i });
  await report.waitFor();
  assert.doesNotMatch(await report.innerText(), /pytest|ci\.yml/i);
  assert.deepEqual(f.requests, []);
  console.log('Studio showed the documented unittest recipe and ignored the anchored, tagged description.');
} finally {
  await browser.close();
  await f.close();
}
