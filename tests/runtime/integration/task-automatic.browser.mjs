import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { token } from './project-library.fixture.ts';
import { automaticFixture } from './task-automatic.fixture.ts';

test('an ordinary Unified Chat repair needs no setup or delivery approval', async t => {
  const f = await automaticFixture();
  t.after(f.close);
  const before = f.state();
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'en-US' });
  page.setDefaultTimeout(180000);
  const button = name => page.getByRole('button', { name, exact: true });
  const posts = [];
  page.on('request', req => {
    if (req.method() === 'POST' && /\/projects\/(?:task|verify|deliver)$/u.test(req.url())) posts.push(req.postDataJSON());
  });
  await page.goto(f.url + '/conversation/thread');
  await page.fill('#token', token);
  await page.press('#token', 'Enter');
  await button('Add local project').click();
  await page.fill('#prompt', 'Repair captured line');
  await button('Start isolated repair').click();
  await page
    .getByRole('button', { name: /Run admitted repair|Create integration branch/ })
    .first()
    .waitFor();
  assert.equal(await button('Create integration branch').count(), 0);
  await button('Run admitted repair').click();
  const panel = page.locator('#local-project');
  await panel.getByText(/Delivered locally/).waitFor();
  assert.match(await panel.innerText(), /main\.py.+1 passed/su);
  assert.equal(posts.filter(p => p.decision || p.approval).length, 0);
  assert.equal(posts.filter(p => p.policy).length, 1);
  await button('Review').click();
  const summary = await panel.innerText();
  assert.match(summary, /Standards/);
  assert.match(summary, /Spec/);
  const branch = f.git('for-each-ref', '--format=%(refname)', 'refs/heads/studio/');
  assert.ok(summary.includes(branch));
  assert.equal(f.git('show', branch + ':main.py'), 'fixed');
  assert.deepEqual(f.state(), before);
});
