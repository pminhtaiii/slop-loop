import assert from 'node:assert/strict';
import { seedCorrection } from './task-delivery-summary.fixture.ts';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { token } from './project-library.fixture.ts';
import { deliveryFixture } from './task-local-delivery.fixture.ts';

test('Chat explains the repair once, with separate changes, checks and verdicts in Review', async t => {
  const f = await deliveryFixture();
  t.after(f.close);
  const { taskId, branch, commit, parent } = await seedCorrection(f);
  await f.restore();
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: 'en-US', extraHTTPHeaders: { 'x-studio-caller': 'test' } });
  page.setDefaultTimeout(180000);

  const result = {
    taskId,
    status: 'delivered',
    branch,
    commit,
    parent,
    source: 'working',
    inherited: '+captured',
    diff: '+fixed',
    changes: [
      { path: 'main.py', kind: 'modified' },
      { path: 'other.py', kind: 'modified' },
    ],
    checks: [{ recipe: 'pytest', selection: 'unit' }],
    assessment: {
      reports: [
        { role: 'standards', status: 'pass', findings: [], dispositions: [{ resolution: 'resolved' }] },
        { role: 'spec', status: 'pass', findings: [] },
      ],
      omitted: ['optional'],
    },
    passed: 6,
    failed: 1,
    unrelated: ['baseline-case'],
    corrections: 1,
  };
  let value;
  const panel = page.locator('#local-project');
  await page.route('**/conversations/projects/recover', route => {
    if (!value) return route.continue();
    const body = route.request().postDataJSON();
    return route.fulfill({ json: { ok: true, result: body.taskId ? value : { tasks: [taskId] } } });
  });
  await page.goto(f.url + '/conversation/thread');
  await page.fill('#token', token);
  await page.press('#token', 'Enter');
  const saved = page.getByLabel('Saved repairs');
  await saved.waitFor();
  await page.waitForFunction(() => document.querySelector('#local-project select:enabled'));
  const text = await panel.innerText();
  for (const phrase of ['Delivered locally', 'main.py', 'other.py', 'pytest', '6 passed', '1 failed', 'baseline', 'inherited', 'review', 'refs/heads/studio/']) assert.ok(text.includes(phrase), text);
  assert.ok(!text.includes('+fixed'));
  const review = panel.getByRole('button', { name: 'Review', exact: true });
  await review.click();
  for (const phrase of ['Inherited work', '+captured', 'Reviewed repair', '+fixed', 'pytest', 'unit', 'Standards', 'Spec', 'baseline-case', result.commit, result.parent])
    assert.ok((await panel.innerText()).includes(phrase), phrase);
  await review.click();
  assert.ok(!(await panel.innerText()).includes('+fixed'));
  async function reopen(next) {
    value = next;
    await saved.selectOption('');
    await saved.selectOption(taskId);
    await page.waitForFunction(() => document.querySelector('#local-project select:enabled'));
    return panel.innerText();
  }
  const single = await reopen({
    ...result,
    changes: [result.changes[0]],
    failed: 0,
    unrelated: [],
    inherited: '',
    corrections: 0,
    assessment: { reports: result.assessment.reports.map(r => ({ ...r, dispositions: [] })), omitted: [] },
  });
  assert.ok(single.length < text.length);
  assert.equal(single.split('Delivered locally').length, 2);
  assert.doesNotMatch(single, /baseline-case|inherited|other.py/);
  const fallback = await reopen({ ...result, changes: null });
  assert.ok(fallback.includes(result.branch) && fallback.includes(result.commit), fallback);
  assert.ok(!fallback.includes('+fixed'));
  for (const [reason, phrase] of [
    ['checks-failed', 'checks failed'],
    ['review', 'Review paused'],
    ['delivery', 'Delivery unconfirmed'],
  ]) {
    const held = await reopen({ taskId, status: 'held', reason, message: 'Success! Published!' });
    assert.ok(held.includes(phrase), held);
    assert.doesNotMatch(held, /Delivered locally|Success!|Published!/);
  }
});
