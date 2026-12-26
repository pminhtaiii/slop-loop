import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { initialization } from './task-initialize.fixture.ts';
import { token } from './project-library.fixture.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
const f = await initialization();
try {
  f.save('main.py', 'print(42)');
  const open = async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 850 } });
    page.setDefaultTimeout(45000);
    await page.goto(f.url);
    if (!(await page.isVisible('#conv-token-input'))) await page.click('#conv-operator summary');
    await page.fill('#conv-token-input', token);
    await page.click('#conv-btn-token');
    await page.getByRole('button', { name: 'Add local project' }).click();
    await page.getByRole('button', { name: 'Start isolated repair' }).waitFor();
    return page;
  };
  const page = await open();
  const button = name => page.getByRole('button', { name, exact: true });
  await button('Start isolated repair').click();
  await page.getByText(/Isolated workspace ready/).waitFor();
  assert.equal(await button('Discard repair').count(), 1);
  await button('Discard repair').click();
  await button('Confirm discard').waitFor();
  assert.ok(f.git('for-each-ref', 'refs/studio'));
  await button('Confirm discard').click();
  await page.getByText(/Repair discarded/).waitFor();
  assert.equal(f.git('for-each-ref', 'refs/studio'), '');
  assert.equal(f.git('symbolic-ref', 'HEAD'), 'refs/heads/main');
  await page.close();
  await f.reload();
  const next = await open();
  await next.getByText(/Repair discarded/).waitFor();
  assert.equal(await next.getByRole('button', { name: 'Resume saved repair' }).count(), 0);
  assert.doesNotMatch(await next.locator('body').innerText(), /studio-setup-|refs\/studio/);
  console.log('Explicit discard removed only the private workspace and retained its summary after Studio restart.');
} finally {
  await browser.close();
  await f.close();
}
