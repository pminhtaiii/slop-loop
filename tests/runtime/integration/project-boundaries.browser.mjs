import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { projectFixture, token } from './project-library.fixture.ts';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
const f = await projectFixture();
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  await page.goto(f.url);
  if (!(await page.isVisible('#conv-token-input'))) await page.click('#conv-operator summary');
  await page.fill('#conv-token-input', token);
  await page.click('#conv-btn-token');
  f.picks.push(f.root);
  writeFileSync(join(f.root, 'README.md'), 'pytest');
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await click('Add local project');
  await click('Check repair readiness');
  await page
    .getByText(/isolated runner|Docker unavailable/i)
    .first()
    .waitFor();
  assert.match(await page.locator('body').innerText(), /isolated runner is not configured/i);
  writeFileSync(join(f.root, 'settings.json'), '{"password":"EXCLUDED_CANARY"}');
  await page.fill('#conv-prompt-input', 'Which limit?');
  await page.click('#conv-submit-btn');
  await page.getByText('limit = 7', { exact: true }).first().waitFor();
  assert.doesNotMatch(f.requests.join(''), /EXCLUDED_CANARY/);
  console.log('Unconfigured runner explained. Questions available without credentials.');
} finally {
  await browser.close();
  await f.close();
}
