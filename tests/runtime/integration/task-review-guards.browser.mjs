import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { overflowFixture } from './task-review-guards.fixture.ts';
import { token } from './project-library.fixture.ts';

const browser = await chromium.launch({ channel: 'chrome' });
try {
  const f = await overflowFixture('count');
  try {
    const before = f.state();
    const page = await browser.newPage();
    page.setDefaultTimeout(240000);
    await page.goto(f.url);
    if (!(await page.isVisible('#conv-token-input'))) await page.click('#conv-operator summary');
    await page.fill('#conv-token-input', token);
    await page.click('#conv-btn-token');
    await page.getByRole('button', { name: 'Add local project' }).click();
    await page.getByRole('button', { name: 'Start isolated repair' }).click();
    await page.getByText(/Isolated workspace ready/).waitFor();
    await page.fill('#conv-prompt-input', 'Repair captured line');
    await page.getByRole('button', { name: 'Run admitted repair' }).click();
    const panel = page.locator('#task-verification');
    await panel.getByText('Spec · Blocked').waitFor();
    const text = await panel.innerText();
    assert.match(text, /combined findings exceed the coder assignment limit/);
    assert.match(text, /18 corrections · 0 advisories · 0 of 3 rounds used/);
    assert.equal(text.match(/req-standards issue/g)?.length, 9);
    assert.equal(text.match(/req-spec issue/g)?.length, 9);
    assert.equal(await panel.getByRole('button').count(), 0);
    assert.equal(f.attempts.length, 0);
    assert.deepEqual(f.state(), before);
    console.log('Both complete reports remained visible. Studio explained the assignment limit, spent zero rounds and offered no dispatch.');
  } finally {
    await f.close();
  }
} finally {
  await browser.close();
}
