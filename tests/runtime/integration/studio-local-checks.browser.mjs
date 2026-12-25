import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { fixture, token } from './studio-local-projects.fixture.ts';

const { chromium } = createRequire(import.meta.url)('playwright');
const f = fixture();
const browser = await chromium.launch({ channel: 'chrome' });
const ui = await f.start();
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  await page.goto(ui.url);
  if (!(await page.locator('#conv-token-input').isVisible())) await page.locator('#conv-operator summary').click();
  await page.fill('#conv-token-input', token);
  await Promise.all([page.waitForResponse('**/api/conversations/targets'), page.click('#conv-btn-token')]);
  await page.getByRole('button', { name: 'Add local project' }).click();
  await page.getByText('Supports: Ask codebase', { exact: true }).waitFor();
  const button = page.getByRole('button', { name: 'Discover checks' });
  const status = page.locator('#project-checks');
  await button.click();
  await page.getByText(/No supported checks/u).waitFor();
  writeFileSync(join(f.root, 'README.md'), 'pytest\npython -m unittest discover');
  await button.click();
  await page.getByText(/Multiple top checks/u).waitFor();
  assert.match(await status.innerText(), /pytest.*README\.md/u);
  assert.match(await status.innerText(), /unittest.*README\.md/u);
  assert.match(await status.innerText(), /unvalidated/iu);
  writeFileSync(join(f.root, 'pytest.ini'), '[pytest]');
  await button.click();
  await page
    .getByText(/pytest.*pytest\.ini/u)
    .first()
    .waitFor();
  assert.doesNotMatch(await status.innerText(), /Multiple top checks/u);
  assert.equal(f.calls.length, 0);
  console.log('No recipe, tied documentation, project preference and unvalidated provenance passed');
} finally {
  await browser.close();
  await ui.close();
  f.cleanup();
}
