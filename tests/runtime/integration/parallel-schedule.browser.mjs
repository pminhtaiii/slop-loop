import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { scheduleFixture, change, source } from './parallel-schedule.fixture.ts';
import { instruction } from './investigator.fixture.ts';
import { token } from './project-library.fixture.ts';

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ locale: 'en-US' });
page.setDefaultTimeout(600000);
const release = Promise.withResolvers();
const sibling = Promise.withResolvers();
const f = await scheduleFixture({
  ids: ['a', 'b', 'c'],
  async coder(id, text) {
    if (id === 'a') await release.promise;
    if (id === 'b') await sibling.promise;
    if (id === 'c') sibling.resolve();
    return change(id, text);
  },
});
const click = name => page.getByRole('button', { name, exact: true }).click();
try {
  const before = f.state();
  await page.goto(f.url + '/conversation/thread');
  await page.fill('#token', token);
  await page.press('#token', 'Enter');
  await click('Add local project');
  await click('Start isolated repair');
  await page.getByText(/Isolated workspace ready/).waitFor();
  await page.fill('#prompt', instruction);
  await click('Run admitted repair');
  await page.getByText(/Review the fix/).waitFor();
  const panel = page.locator('#local-project');
  assert.doesNotMatch(await panel.innerText(), /executionPlan|refs\/studio|Enable the second rule/);
  await panel.locator('details summary').press('Enter');
  await click('Approve plan');
  await panel
    .locator('details[open] li:nth-child(3)')
    .filter({ hasText: /Waiting for a prerequisite/ })
    .waitFor({ timeout: 90000 });
  assert.deepEqual(f.events, ['investigator', 'a', 'b']);
  assert.equal(f.inputs.get('a'), source);
  assert.equal(f.inputs.get('b'), source);
  release.resolve();
  await panel.getByText(/Approval needed/).waitFor();
  assert.equal(f.inputs.get('c'), change('a', source));
  assert.deepEqual(f.events, ['investigator', 'a', 'b', 'c', 'standards', 'spec']);
  assert.deepEqual(f.state(), before);
  console.log('Unified Chat approved one plan, showed two active coders and a waiting successor, and retained delivery approval.');
} finally {
  release.resolve();
  sibling.resolve();
  await page.close();
  await f.close();
  await browser.close();
}
