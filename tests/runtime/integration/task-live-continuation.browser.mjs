import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { token } from './project-library.fixture.ts';
import { continuationFixture } from './task-live-continuation.fixture.ts';

const f = await continuationFixture();
const browser = await chromium.launch({ channel: 'chrome' });
async function open() {
  const page = await browser.newPage({ locale: 'en-US' });
  page.setDefaultTimeout(360000);
  page.on('response', async res => {
    if (/projects\/(progress|verify|recover)$/.test(res.url())) {
      const { result } = await res.json();
      console.log(res.url().split('/').at(-1), result?.status, result?.reason, result?.verification?.status, f.events.join(' '));
    }
  });
  await page.goto(f.url + '/conversation/thread');
  await page.fill('#token', token);
  await page.press('#token', 'Enter');
  await page.waitForFunction(() => document.querySelector('#auth').hidden);
  return page;
}
const button = (page, name) => page.getByRole('button', { name, exact: true });
async function ready(page) {
  await page.waitForFunction(() => document.querySelector('#local-project button:enabled'));
  return page.innerText('#local-project');
}
async function act(page, name) {
  const action = button(page, name);
  assert.ok(await action.isVisible(), await page.innerText('#local-project'));
  await action.click();
  return ready(page);
}
try {
  const before = f.state();
  const page = await open();
  await button(page, 'Add local project').click();
  await ready(page);
  assert.match(await act(page, 'Start isolated repair'), /Isolated workspace ready/);
  await page.fill('#prompt', 'Repair the captured line');
  assert.match(await act(page, 'Run admitted repair'), /Standards · Blocked.*Spec · Blocked/);
  assert.match(await act(page, 'Assign corrections to coder'), /Correction saved.*1 of 3 rounds used/);
  await page.close();
  await f.restart();
  const restored = await open();
  assert.match(await ready(restored), /Correction saved.*1 of 3 rounds used/);
  assert.deepEqual(f.events, ['reproduce', 'coder', 'candidate', 'standards', 'spec', 'coder']);
  assert.match(await act(restored, 'Check correction and resume reviewers'), /Approval needed.*Standards · Passed.*Spec · Passed/);
  assert.deepEqual(f.events.slice(6), ['candidate', 'standards', 'spec']);
  assert.equal(await button(restored, 'Check correction and resume reviewers').count(), 0);
  assert.deepEqual(f.state(), before);
  console.log('Chrome reopened idle after one correction. Fresh checks resumed the two original reviewers and stopped at approval.');
} finally {
  await browser.close();
  await f.close();
}
