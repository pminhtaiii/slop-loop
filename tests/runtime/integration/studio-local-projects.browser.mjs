import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixture, token } from './studio-local-projects.fixture.ts';

const { chromium } = createRequire(import.meta.url)('playwright');
const f = fixture();
const browser = await chromium.launch({ channel: 'chrome' });
let ui = await f.start();
async function open() {
  const page = await browser.newPage();
  page.setDefaultTimeout(20000);
  await page.goto(ui.url);
  if (!(await page.locator('#conv-token-input').isVisible())) await page.locator('#conv-operator summary').click();
  await page.fill('#conv-token-input', token);
  await Promise.all([page.waitForResponse('**/api/conversations/targets'), page.click('#conv-btn-token')]);
  return page;
}
try {
  const page = await open();
  const add = async folder => {
    f.control.folder = folder;
    const [response] = await Promise.all([page.waitForResponse(r => r.url().endsWith('/targets') && r.request().method() === 'POST'), page.getByRole('button', { name: 'Add local project' }).click()]);
    return response.status();
  };
  const options = page.locator('#python-target optgroup option');
  assert.equal(await add(undefined), 200);
  assert.equal(await add(f.dir), 400);
  assert.equal(await options.count(), 0);
  assert.equal(await add(f.root), 200);
  await page.getByText('Supports: Ask codebase', { exact: true }).waitFor();
  assert.equal(await add(f.root), 200);
  await page.waitForFunction(() => document.querySelector('#python-target').value);
  assert.equal(await options.count(), 1);
  const linked = join(f.dir, 'Other');
  f.git('worktree', 'add', '--detach', linked);
  assert.equal(await add(linked), 200);
  await page.waitForFunction(() => document.querySelector('#python-target').selectedOptions[0]?.textContent === 'Other');
  assert.equal(await options.count(), 2);
  const delayed = Promise.withResolvers();
  const resume = Promise.withResolvers();
  await page.route(
    '**/api/conversations/targets',
    async route => {
      delayed.resolve();
      await resume.promise;
      await route.continue();
    },
    { times: 1 },
  );
  const pending = add(linked);
  await delayed.promise;
  await page.selectOption('#python-target', { label: 'Payments' });
  resume.resolve();
  assert.equal(await pending, 200);
  await page.waitForFunction(() => !document.querySelector('#add-local-project').disabled);
  assert.equal(await page.locator('#python-target').evaluate(el => el.selectedOptions[0].textContent), 'Payments');
  await page.close();
  await ui.close();
  ui = await f.start();
  const reopened = await open();
  await reopened.selectOption('#python-target', { label: 'Payments' });
  assert.equal(await reopened.locator('#python-target optgroup option').count(), 2);
  console.log('Picker cancellation, unsupported selection, re-add, linked worktree and host restart passed');
  f.health.offline = true;
  await reopened.fill('#conv-prompt-input', 'Why is payment validated?');
  await reopened.click('#conv-submit-btn');
  await reopened.getByText('Current project evidence unavailable. Check the question service and try again.', { exact: true }).waitFor();
  assert.equal(await reopened.locator('#python-target').evaluate(el => el.selectedOptions[0].textContent), 'Payments');
  assert.equal(f.calls.length, 0);
  console.log('Unavailable source offers retry without losing current selection');
} finally {
  await browser.close();
  await ui.close();
  f.cleanup();
}
