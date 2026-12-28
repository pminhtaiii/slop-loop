import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { token } from './project-library.fixture.ts';
import { startFixture } from './task-start.fixture.ts';

test('Studio asks on dirty starts, forgets cancellation and previews before branch creation', async t => {
  const f = await startFixture();
  t.after(f.close);
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'en-US' });
  page.setDefaultTimeout(120000);
  const button = name => page.getByRole('button', { name, exact: true });
  f.save('main.py', 'in progress');
  const before = f.state();
  await page.goto(f.url + '/conversation/thread');
  await page.fill('#token', token);
  await page.press('#token', 'Enter');
  await button('Add local project').click();
  await page.fill('#prompt', 'Fix payment');
  for (let i = 0; i < 2; i++) {
    const response = page.waitForResponse(r => r.url().endsWith('/projects/task'));
    await button('Start isolated repair').click();
    assert.equal((await (await response).json()).result.status, 'choose');
    await button('Start fresh from main').waitFor();
    await button('Include my current work').waitFor();
    if (!i) await button('Cancel setup').click();
  }
  await button('Include my current work').click();
  await page.getByText(/Working state .*refs\/heads\/studio\//).waitFor();
  assert.equal(f.git('for-each-ref', 'refs/heads/studio'), '');
  await button('Create integration branch').click();
  await page.getByText(/Workspace ready/).waitFor();
  assert.match(f.git('for-each-ref', '--format=%(refname)', 'refs/heads/studio'), /^refs\/heads\/studio\/[a-f0-9]{64}$/);
  assert.deepEqual(f.state(), before);
});
