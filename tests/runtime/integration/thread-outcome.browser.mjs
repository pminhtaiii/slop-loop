import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { outcomeFixture } from './thread-outcome-fixture.ts';
import { positive } from './studio-auto-repair-fixture.ts';
import { token } from './studio-intake-fixture.ts';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
async function journey(width, status, configure, check) {
  const f = await outcomeFixture(status);
  try {
    configure(f.steps);
    const page = await browser.newPage({ locale: 'en-US', viewport: { width, height: 850 } });
    page.setDefaultTimeout(10000);
    page.on('pageerror', e => console.error(e.message));
    await page.goto(f.ui.url + '/conversation/thread');
    await page.fill('#token', token);
    await page.press('#token', 'Enter');
    await page.fill('#prompt', positive);
    await page.press('#prompt', 'Enter');
    await page.getByRole('button', { name: 'Approve plan' }).click();
    try {
      await check(page);
    } catch (error) {
      console.error(await page.locator('#feed').innerText(), f.actions);
      throw error;
    }
    assert.deepEqual(f.actions, ['experiments', 'decision', 'directions', 'continue']);
    await page.close();
  } finally {
    await f.ui.close();
  }
}
try {
  for (const width of [390, 1280])
    await journey(
      width,
      'completed',
      () => {},
      async page => {
        await page.getByText(/Delivered locally/).waitFor();
        assert.match(await page.getByText(/Delivered locally/).innerText(), /Subtract instead of adding.*calc.py.*unit/);
        assert.equal(await page.getByRole('dialog').count(), 0);
        if (width === 1280) {
          await page.click('#new');
          await page.locator('#history button').first().click();
          assert.equal(await page.getByText(/Delivered locally/).count(), 1);
        }
        const patch = page.getByText('+ return a-b', { exact: false });
        assert.equal(await patch.isVisible(), false);
        await page.getByText('Review changes', { exact: true }).press('Enter');
        assert.ok(await patch.isVisible());
        await page.waitForFunction(() => {
          const pane = document.querySelector('#feed').getBoundingClientRect();
          const review = document.querySelector('details[open]').getBoundingClientRect();
          return review.top >= pane.top - 1 && review.bottom <= pane.bottom + 1;
        });
        const evidence = await page.locator('details[open]').innerText();
        assert.match(evidence, /Applied patch.*calc.py/);
        assert.match(evidence, /Baseline unavailable/);
        assert.match(evidence, /Verification passed/);
        assert.match(evidence, /Independent replay unavailable/);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        console.log(width, 'local result and keyboard Review');
      },
    );
  for (const [status, configure, reason, progress, next] of [
    ['failed', steps => steps.splice(1, 3, ['verification_completed', 'Required verification did not pass', 'failure']), /Verification failed/, /Patch applied/, /Inspect the failing checks/],
    ['incomplete', steps => steps.splice(2, 2, ['review_completed', 'Reviewer reported findings', 'failure']), /Review rejected/, /Verification passed/, /Inspect the findings/],
    ['failed', steps => steps.splice(0, 4, ['task_failed', 'Provider HTTP 429', 'failure']), /Rate limit/, /Plan approved/, /Wait for the limit/],
    ['completed', steps => steps.splice(3, 0, ['task_interrupted', 'Connection lost', 'failure']), /Delivery unconfirmed/, /Review accepted/, /Check the owner/],
    ['completed', steps => steps.pop(), /Delivery unconfirmed/, /Review accepted/, /Check the owner/],
    ['completed', steps => steps.push(['patch_applied', 'Second patch']), /Delivery unconfirmed/, /Patch applied/, /Check the owner/],
    ['completed', steps => steps.splice(0, 4, ['plan_proposed', 'Model says all checks passed', 'info']), /Delivery unconfirmed/, /Plan approved/, /Check the owner/],
  ]) {
    await journey(1280, status, configure, async page => {
      await page.getByText('Review changes', { exact: true }).waitFor();
      const output = await page.locator('#feed').innerText();
      for (const text of [reason, progress, next]) assert.match(output, text);
      assert.doesNotMatch(output, /Delivered locally/);
      if (String(reason).includes('Rate limit')) {
        await page.getByText('Review changes', { exact: true }).press('Space');
        assert.match(await page.locator('details[open]').innerText(), /Proposed patch/);
      }
      console.log(status, reason, progress, next);
    });
  }
} finally {
  await browser.close();
}
