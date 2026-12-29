import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { token } from './project-library.fixture.ts';
import { deliveryFixture } from './task-local-delivery.fixture.ts';

test('Studio previews the reviewed local commit and confirms the delivered branch', async t => {
  const f = await deliveryFixture();
  t.after(f.close);
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'en-US' });
  page.setDefaultTimeout(180000);
  const button = name => page.getByRole('button', { name, exact: true });
  f.git('branch', '-M', 'main');
  const before = f.git('rev-parse', 'HEAD');
  await page.goto(f.url + '/conversation/thread');
  await page.fill('#token', token);
  await page.press('#token', 'Enter');
  await button('Add local project').click();
  await page.fill('#prompt', 'Repair captured line');
  await button('Start isolated repair').click();
  await button('Include my current work').click();
  await button('Create integration branch').click();
  await button('Run admitted repair').click();
  await page
    .locator('#local-project')
    .getByText(/Approval needed for this commit/)
    .waitFor();
  assert.equal(await button('Approve verified commit').count(), 1);
  await button('Approve verified commit').click();
  const panel = page.locator('#local-project');
  await button('Approve local delivery').waitFor();
  const text = await panel.innerText();
  for (const evidence of ['Standards', 'Spec', '+captured', '+fixed', '-captured', 'Studio verified repair', 'refs/heads/studio/']) assert.ok(text.includes(evidence), text);
  const ref = f.git('for-each-ref', '--format=%(refname)', 'refs/heads/studio/');
  assert.equal(f.git('rev-parse', ref), before);
  await button('Approve local delivery').click();
  await panel.getByText(/Delivered locally/).waitFor();
  assert.equal(f.git('show', ref + ':main.py'), 'fixed');
  assert.equal(f.git('rev-parse', 'HEAD'), before);
});
