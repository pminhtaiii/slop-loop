import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { activityFixture, parallel, meter, wording } from './parallel-activity.fixture.ts';
import { token } from './project-library.fixture.ts';
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ locale: 'en-US' });
page.setDefaultTimeout(180000);
const pending = Promise.withResolvers();
const started = Promise.withResolvers();
const usage = meter(async (_, signal) => {
  if (usage.inputs.length === 1) return wording('Updating discount validation and adding tests');
  started.resolve(signal);
  return pending.promise;
}, 2);
const f = await activityFixture({ wording: usage.policy });
const click = name => page.getByRole('button', { name, exact: true }).click();
async function enter() {
  await page.fill('#token', token);
  await page.press('#token', 'Enter');
}
try {
  await page.goto(f.url + '/conversation/thread');
  await enter();
  await click('Add local project');
  await click('Start isolated repair');
  await page.getByText(/Isolated workspace ready/).waitFor();
  await page.fill('#prompt', f.instruction);
  await click('Run admitted repair');
  await page.getByText(/Review the fix/).waitFor();
  const panel = page.locator('#local-project');
  const line = panel.locator('details summary');
  assert.equal(await panel.locator('details').count(), 1);
  await line.filter({ hasText: /discount/ }).waitFor();
  assert.equal(await panel.locator('details[open]').count(), 0);
  await line.press('Enter');
  assert.equal(await panel.getByRole('button', { name: 'Approve plan' }).isVisible(), true);
  await click('Approve plan');
  await f.approve();
  f.emit(parallel);
  await panel.getByText(/Waiting for a prerequisite/).waitFor();
  await line.filter({ hasText: /adding tests/ }).waitFor();
  assert.deepEqual(usage.inputs, [{ locale: 'en', subject: 'discount validation', actions: ['edit', 'test'] }]);
  const testing = [{ role: 'coder', action: 'test' }];
  f.emit({ sequence: 4, rows: testing, commentary: { purpose: 'intention', text: 'Testing discount validation' } });
  await line.filter({ hasText: /Testing discount validation/ }).waitFor();
  assert.equal(await panel.locator('details[open] li').count(), 1);
  // Start the bounded request only after the browser has rendered the testing row.
  f.emit({ sequence: 5, rows: testing });
  const signal = await started.promise;
  await page.selectOption('#lang', 'vi');
  assert.equal(signal.aborted, false);
  pending.resolve(wording('Retesting discount validation'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(usage.statuses, ['observed', 'observed']);
  const later = await page.waitForResponse(response => response.url().endsWith('/activity') && response.request().postDataJSON().activity === 'vi');
  assert.doesNotMatch((await later.json()).result.text, /Retesting/);
  await line.filter({ hasText: /giảm giá/ }).waitFor();
  assert.doesNotMatch(await line.innerText(), /Retesting/);
  f.emit({ sequence: 6, rows: [{ role: 'merger', action: 'failed', evidence: 'conflict' }] });
  await line.filter({ hasText: /thất bại/ }).waitFor();
  assert.equal(await panel.locator('details[open]').count(), 1);
  await line.press('Space');
  assert.equal(await panel.locator('details[open]').count(), 0);
  assert.equal(await panel.getByRole('alert').isVisible(), true);
  f.emit({ sequence: 7, rows: [{ role: 'coder', action: 'repair' }] });
  await line.filter({ hasText: /Đang sửa/ }).waitFor();
  assert.equal(await panel.getByRole('alert').count(), 0);
  f.emit({
    sequence: 8,
    rows: [
      { role: 'standards', action: 'review' },
      { role: 'spec', action: 'review' },
    ],
  });
  await line.filter({ hasText: /Đang đánh giá/ }).waitFor();
  await page.reload();
  await enter();
  await line.filter({ hasText: /Reviewing discount validation/ }).waitFor();
  assert.equal(usage.inputs.length, 2);
  assert.deepEqual(f.calls, ['reproduce', 'investigator', 'coder']);
  console.log('Compact activity, keyboard, language, stable details and separate approval passed');
  console.log('Metered wording, local fallback and stale language refusal passed');
  console.log('Visible failure, correction, review and authenticated reload passed');
} finally {
  await page.close();
  await f.close();
  await browser.close();
}
