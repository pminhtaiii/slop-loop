import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { intakeFixture } from './thread-intake-fixture.ts';
import { referenceFixture, followup } from './thread-reference-fixture.ts';
import { token } from './studio-intake-fixture.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
async function visit(ui, width) {
  const page = await browser.newPage({ locale: 'en-US', viewport: { width, height: 800 } });
  await page.route('**/conversations/targets', async route => {
    const response = await route.fetch();
    const json = await response.json();
    json.result[0].issueProject = 'example/billing';
    await route.fulfill({ response, json });
  });
  await page.goto(ui.url + '/conversation/thread');
  await page.fill('#token', token);
  await page.press('#token', 'Enter');
  return page;
}
async function send(page, text) {
  await page.fill('#prompt', text);
  await page.press('#prompt', 'Enter');
  await page.waitForSelector('#prompt:enabled');
}
try {
  const { ui, requests } = await intakeFixture();
  try {
    const page = await visit(ui, 1280);
    const issues = [];
    page.on('request', r => {
      if (r.url().includes('/api/') && r.method() === 'POST') issues.push(r.url());
    });
    await send(page, 'Triage only: please fix subtraction. Five minus three returned eight.');
    assert.match(await page.innerText('#thread'), /Which result did you expect/);
    await send(page, 'Explain https://github.com/example/billing/issues/1');
    assert.equal(issues.length, 1);
    assert.match(await page.innerText('#thread'), /new thread/i);
    for (let i = 0; i < 20; i++) {
      await page.click('#new');
      await send(page, 'Fix it');
    }
    assert.equal(await page.locator('#history button').count(), 20);
    await page.locator('#history button').filter({ hasText: 'Triage only' }).click();
    await send(page, 'I expected two.');
    assert.deepEqual(requests, ['/api/uc01/triage', '/api/uc01/triage/case1/answers']);
    console.log('Pending triage survives a URL and history pressure, then receives the answer.');
    await page.close();
  } finally {
    await ui.close();
  }
  const f = await referenceFixture();
  try {
    const page = await visit(f.ui, 390);
    await send(page, 'Why does doubling fail?');
    await send(page, followup);
    assert.match(await page.innerText('#thread'), /It doubles\.[\s\S]*It adds\./);
    const post = page.waitForResponse(r => r.url().endsWith('/intake'));
    await page.fill('#prompt', 'Okay, fix it');
    await page.press('#prompt', 'Enter');
    const response = await post;
    assert.equal(response.request().postDataJSON().reference.turnId, 'turn2');
    assert.equal(response.status(), 202);
    assert.equal(f.starts.length, 1);
    console.log('Latest cited answer supplies one repair.');
  } finally {
    await f.ui.close();
  }
} finally {
  await browser.close();
}
