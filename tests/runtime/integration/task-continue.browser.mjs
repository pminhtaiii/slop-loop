import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { token } from './project-library.fixture.ts';
import { deliveryFixture } from './task-local-delivery.fixture.ts';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

test('Reopen a local delivery after cleanup and continue only on its original tip', async t => {
  const f = await deliveryFixture();
  t.after(f.close);
  Object.assign(f.policy, { cleanup: () => true });
  const { selection, taskId, branch, verification } = await f.repair();
  const key = { selection, taskId };
  assert.equal((await f.request('/verify', { ...key, decision: 'approve', binding: verification.binding })).status, 'committed');
  const proposal = await f.request('/deliver', key);
  const delivered = await f.request('/deliver', { ...key, decision: 'approve', binding: proposal.binding });
  assert.equal(delivered.status, 'delivered');
  assert.equal(existsSync(join(f.directory, 'tasks', taskId, 'work')), false);
  await f.restore();
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'en-US', extraHTTPHeaders: { 'x-studio-caller': 'test' } });
  page.setDefaultTimeout(180000);
  const button = name => page.getByRole('button', { name, exact: true });
  const open = async () => {
    await page.goto(f.url + '/conversation/thread');
    await page.fill('#token', token);
    const recover = r => r.url().endsWith('/projects/recover');
    const [listed, recovered] = await Promise.all([
      page
        .waitForResponse(r => recover(r) && !r.request().postDataJSON()?.taskId)
        .then(async response => {
          assert.equal(response.status(), 200);
          const body = await response.json();
          assert.deepEqual(body.result.tasks, [taskId]);
          return body;
        }),
      page.waitForResponse(r => recover(r) && r.request().postDataJSON()?.taskId === taskId),
      page.press('#token', 'Enter'),
    ]);
    assert.ok(listed.ok);
    assert.equal((await recovered.json()).result.status, 'delivered');
    await button('Continue on this branch').waitFor();
    await page.fill('#prompt', 'Repair captured line');
  };
  await open();
  f.git('update-ref', branch, 'HEAD');
  await button('Continue on this branch').click();
  await page.getByText(/Cannot continue/).waitFor();
  f.git('update-ref', branch, delivered.commit);
  await open();
  await button('Continue on this branch').click();
  await button('Run admitted repair').waitFor();
  assert.equal(f.git('rev-parse', branch), delivered.commit);
  assert.equal(f.git('for-each-ref', '--format=%(refname)', 'refs/heads/studio'), branch);
  assert.equal(f.reviews.length, 2);
});
