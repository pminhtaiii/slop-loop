import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { recoveryFixture } from './task-recovery.fixture.ts';
import { token } from './project-library.fixture.ts';
const browser = await chromium.launch({ channel: 'chrome' });
const f = await recoveryFixture();
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 850 } });
  page.setDefaultTimeout(45000);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  async function open() {
    await page.goto(f.url);
    if (!(await page.isVisible('#conv-token-input'))) await page.click('#conv-operator summary');
    await page.fill('#conv-token-input', token);
    await page.click('#conv-btn-token');
    await click('Add local project');
    await page.getByRole('button', { name: 'Start isolated repair' }).waitFor();
  }
  for (let i = 0; i < 2; i++) {
    await open();
    await click('Start isolated repair');
    await page.getByText(/Isolated workspace ready · /).waitFor();
  }
  await f.restart();
  await open();
  const select = page.getByLabel('Saved repairs');
  await select.locator('option').nth(2).waitFor({ state: 'attached' });
  const [a, b] = await select.locator('option').evaluateAll(options => options.slice(1).map(o => o.value));
  await select.selectOption(a);
  const refresh = page.getByRole('button', { name: 'Refresh workspace' });
  await refresh.waitFor();
  const delayed = Promise.withResolvers(),
    release = Promise.withResolvers();
  await page.route(
    '**/projects/task',
    async route => {
      const response = await route.fetch();
      delayed.resolve();
      await release.promise;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await refresh.click();
  await delayed.promise;
  await select.selectOption(b);
  await page.getByText('Isolated workspace ready.', { exact: true }).waitFor();
  release.resolve();
  const second = page.waitForRequest('**/projects/task');
  await refresh.click();
  assert.equal((await second).postDataJSON().taskId, b);
  await page.getByText(/Isolated workspace ready · /).waitFor();
  const pending = Promise.withResolvers();
  await page.route('**/projects/progress', async route => {
    await pending.promise;
    await route.abort();
  });
  await page.route('**/projects/verify', route => route.fulfill({ json: { ok: true, result: { status: 'checking' } } }));
  await click('Run admitted repair');
  await page.getByText(/Verifying repair/).waitFor();
  pending.resolve();
  await page.getByText(/Progress unknown/).waitFor();
  assert.equal(await page.locator('#task-verification').isVisible(), false);
  assert.deepEqual(f.calls, []);
  console.log('Reopened two repairs, retained the selected workspace through a stale Refresh, cleared verification after uncertain progress.');
} finally {
  await browser.close();
  await f.close();
}
