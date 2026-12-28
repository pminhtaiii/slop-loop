import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { token } from './project-library.fixture.ts';
import { liveFixture } from './task-live.fixture.ts';

const browser = await chromium.launch({ channel: 'chrome' });
const f = await liveFixture();
try {
  const page = await browser.newPage({ locale: 'en-US' });
  page.setDefaultTimeout(300000);
  const before = f.state();
  await page.goto(f.url + '/conversation/thread');
  await page.fill('#token', token);
  await page.press('#token', 'Enter');
  const click = name => page.getByRole('button', { name, exact: true }).click();
  await click('Add local project');
  await click('Start isolated repair');
  await page.getByText(/Isolated workspace ready/).waitFor();
  await page.fill('#prompt', 'Repair the captured line');
  await click('Run admitted repair');
  const panel = page.locator('#local-project');
  await panel.getByText(/Approval needed/).waitFor();
  assert.match(await panel.innerText(), /Standards · Passed.*Spec · Passed/);
  assert.deepEqual(f.events, ['reproduce', 'coder', 'candidate', 'standards', 'spec']);
  assert.deepEqual(f.state(), before);
  console.log('Unified chat showed both verdicts and held for approval without checkout changes.');
} finally {
  await browser.close();
  await f.close();
}
