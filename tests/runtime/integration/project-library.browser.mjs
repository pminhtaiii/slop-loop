import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { projectFixture, token } from './project-library.fixture.ts';

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
const f = await projectFixture();
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 850 } });
  page.setDefaultTimeout(12000);
  const picker = page.getByRole('combobox', { name: 'Python project' });
  const add = page.getByRole('button', { name: 'Add local project' });
  async function visit() {
    await page.goto(f.url);
    if (!(await page.isVisible('#conv-token-input'))) await page.click('#conv-operator summary');
    await page.fill('#conv-token-input', token);
    await page.click('#conv-btn-token');
    await add.waitFor();
  }
  const open = async path => {
    f.picks.push(path);
    const response = page.waitForResponse(r => r.url().endsWith('/conversations/projects'));
    await add.click();
    return (await response).status();
  };
  const ask = async text => {
    await page.fill('#conv-prompt-input', text);
    await page.click('#conv-submit-btn');
  };
  const original = f.state();
  await visit();
  assert.equal(await open(undefined), 200);
  assert.equal(await open(f.base), 400);
  assert.equal(await picker.locator('option').count(), 1);
  for (const path of [f.root, f.root, f.linked]) assert.equal(await open(path), 200);
  await picker.locator('option', { hasText: 'Sandbox' }).waitFor({ state: 'attached' });
  assert.equal(await picker.locator('option').count(), 3);
  assert.deepEqual(f.requests, []);
  assert.deepEqual(f.state(), original);
  await f.restart();
  await visit();
  await picker.selectOption({ label: 'Payments' });
  const selected = await picker.inputValue();
  f.control.online = false;
  await ask('Which limit?');
  await page
    .getByText(/try again/i)
    .first()
    .waitFor();
  assert.equal(await picker.inputValue(), selected);
  f.control.online = true;
  await ask('Which limit?');
  await page.getByText('limit = 7', { exact: true }).first().waitFor();
  f.save('limit = 11');
  await ask('And now?');
  await page.getByText('limit = 11', { exact: true }).first().waitFor();
  assert.doesNotMatch((await page.locator('body').innerText()) + JSON.stringify(f.requests), /EXCLUDED_CANARY|studio-library-/);
  console.log('Passed picker cancellation, unsupported root, linked worktrees, deduplication, restart, outage and current saved questions.');
} finally {
  await browser.close();
  await f.close();
}
