import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { resumeFixture, change, source } from './parallel-resume.fixture.ts';
import { instruction } from './investigator.fixture.ts';
import { token } from './project-library.fixture.ts';

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ locale: 'en-US' });
page.setDefaultTimeout(600000);
const options = { pause: 'verified', correction: true };
const f = await resumeFixture(options);
const click = name => page.getByRole('button', { name, exact: true }).click();
async function open() {
  await page.goto(f.url + '/conversation/thread');
  await page.fill('#token', token);
  await page.press('#token', 'Enter');
  await click('Add local project');
}
const panel = page.locator('#local-project');
try {
  const before = f.state();
  await open();
  await click('Start isolated repair');
  await page.getByText(/Isolated workspace ready/).waitFor();
  await page.fill('#prompt', instruction);
  await click('Run admitted repair');
  await panel.getByText(/Review the fix/).waitFor();
  const stopped = page.waitForResponse(r => r.url().endsWith('/progress'));
  await click('Approve plan');
  assert.equal((await (await stopped).json()).result.status, 'held');
  assert.deepEqual(f.events, ['investigator', 'a']);
  delete options.pause;
  await f.restart();
  await open();
  await panel.getByText(/Recovered/).waitFor();
  assert.deepEqual(f.events, ['investigator', 'a']);
  async function request(name, path) {
    const result = page.waitForResponse(response => response.url().endsWith('/' + path));
    await click(name);
    const { result: value } = await (await result).json();
    console.log(name, value.status, f.events);
    return value;
  }
  const resumed = await request('Resume saved repair', 'resume');
  assert.equal(resumed.verification?.status, 'changes', JSON.stringify(resumed));
  const corrected = await request('Assign corrections to coder', 'verify');
  assert.equal(corrected.status, 'corrected', JSON.stringify(corrected));
  const reviewed = await request('Check correction and resume reviewers', 'verify');
  assert.equal(reviewed.status, 'approval', JSON.stringify(reviewed));
  await panel.getByText(/Approval needed/).waitFor();
  assert.deepEqual(f.events, ['investigator', 'a', 'c', 'standards', 'spec', 'correction', 'standards', 'spec']);
  assert.equal(f.inputs.get('c'), change('a', source));
  assert.equal(f.checks.at(-1), change('c', change('a', source)).replace('<= 30', '< 31'));
  await f.restart();
  await open();
  await panel.getByText(/Approval needed/).waitFor();
  assert.equal(f.events.length, 8);
  assert.deepEqual(f.state(), before);
  console.log('Unified Chat resumed the verified assignment once, checked a correction, renewed both roles and reopened pending approval.');
} finally {
  await page.close();
  await f.close();
  await browser.close();
}
