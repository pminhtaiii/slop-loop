import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { token } from './project-library.fixture.ts';
import { feedbackFixture } from './task-pr-feedback.fixture.ts';

test('Unified Chat shows one verified reply and the outcome of its authorized resolution', async t => {
  const f = await feedbackFixture();
  t.after(f.close);
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'en-US' });
  page.setDefaultTimeout(240000);
  const button = name => page.getByRole('button', { name, exact: true });
  await page.goto(f.url + '/conversation/thread');
  await page.fill('#token', token);
  await page.press('#token', 'Enter');
  const selected = page.waitForResponse(response => response.url().endsWith('/conversations/projects') && response.request().method() === 'POST');
  await button('Add local project').click();
  assert.ok((await selected).ok());
  // Loading a new thread replaces the composer with the thread draft.
  await button('Start isolated repair').waitFor();
  await page.fill('#prompt', 'Repair captured line');
  const prepared = page.waitForResponse(response => response.url().endsWith('/projects/task') && response.request().postDataJSON().policy);
  await button('Start isolated repair').click();
  assert.equal((await (await prepared).json()).result?.status, 'isolated');
  await button('Run admitted repair').click();
  await button('Preview draft PR').click();
  await button('Push and open draft PR').click();
  const panel = page.locator('#local-project');
  const link = panel.getByRole('link', { name: 'Draft PR #17' });
  await link.waitFor();
  await panel.getByText('Proposed correction').waitFor();
  assert.equal(await button('Review correction').count(), 1);
  const original = f.state.sha;
  await button('Review correction').click();
  await panel.getByText(/ada . team\/demo/).waitFor();
  await panel.getByText(/main.py . Correct fallback/).waitFor();
  await panel.getByLabel('Allow replies').check();
  await panel.getByLabel('Allow resolutions').check();
  await button('Approve isolated repair').click();
  await button('Approve exact commit').waitFor();
  assert.equal(f.state.writes, 2);
  assert.match(await panel.innerText(), /corrected/);
  await button('Approve exact commit').click();
  await button('Approve branch push').waitFor();
  assert.equal(f.state.sha, original);
  await button('Approve branch push').click();
  await panel.getByText('Operation confirmed.').waitFor();
  assert.equal(f.bare('show', '-s', '--format=%P', f.state.sha), original);
  assert.equal(f.state.writes, 3);
  assert.equal(f.state.attempts, 1);
  assert.equal(f.state.actions.length, 0);
  f.state.green = true;
  await f.advance();
  await panel.getByText('Reply confirmed for review1.').waitFor();
  assert.deepEqual(
    f.state.actions.map(a => a.kind),
    ['reply'],
  );
  assert.ok(f.state.actions[0].body.includes('/commit/' + f.state.sha));
  await f.advance();
  await panel.getByText('Resolution confirmed for review1.').waitFor();
  await panel.getByText('Approved conversations settled.').waitFor();
  await f.advance();
  assert.deepEqual(
    f.state.actions.map(a => a.kind),
    ['reply', 'resolve'],
  );
  assert.equal(await button('Review correction').count(), 0);
});
