import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { squashFixture } from './task-review-squash.fixture.ts';
import { token } from './project-library.fixture.ts';

const browser = await chromium.launch({ channel: 'chrome' });
try {
  const f = await squashFixture();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(240000);
    const before = f.state();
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
    await panel.getByText('Spec · Passed').waitFor();
    const text = await panel.innerText();
    assert.match(text, /Same starting and resulting trees/);
    for (const id of Object.values(f.proposal)) assert.ok(id && text.includes(id));
    assert.equal(await panel.getByRole('button').count(), 0);
    assert.equal(f.reviews.length, 2);
    assert.deepEqual(f.state(), before);
    console.log('Studio displayed reviewed and proposed revisions and both matching tree IDs without approval or extra reviews.');
  } finally {
    await f.close();
  }
} finally {
  await browser.close();
}
