import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checksFixture } from './project-checks.fixture.ts';
import { token } from './project-library.fixture.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
const f = await checksFixture();
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 850 } });
  page.setDefaultTimeout(6000);
  let checks = 0;
  page.on('request', r => {
    if (r.url().endsWith('/projects/checks')) checks++;
  });
  const original = f.state();
  await page.goto(f.url);
  if (!(await page.isVisible('#conv-token-input'))) await page.click('#conv-operator summary');
  await page.fill('#conv-token-input', token);
  await page.click('#conv-btn-token');
  f.picks.push(f.root);
  await page.getByRole('button', { name: 'Add local project' }).click();
  const discover = page.getByRole('button', { name: 'Discover checks' });
  await discover.waitFor();
  assert.equal(checks, 0);
  const report = page.locator('#project-checks-report');
  async function inspect(text, pattern) {
    writeFileSync(join(f.root, 'README.md'), text);
    await discover.click();
    await report.filter({ hasText: pattern }).waitFor();
    assert.equal(await page.locator('#conv-prompt-input').isEnabled(), true);
    return report.innerText();
  }
  assert.match(await inspect('pytest', /unvalidated/i), /pytest.*README.md/i);
  assert.match(await inspect('pytest\npython -m unittest discover', /equally ranked/i), /unittest.*README.md/i);
  assert.match(await inspect('pytest && touch sentinel', /No supported check/i), /pytest.ini/);
  assert.equal(checks, 3);
  assert.deepEqual(f.requests, []);
  assert.deepEqual(f.state(), original);
  console.log('Passed on-demand checks, unvalidated provenance, conflicting and missing explanations with questions available.');
} finally {
  await browser.close();
  await f.close();
}
